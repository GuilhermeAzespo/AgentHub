// Rotinas dos provedores de IA no servidor: validação dos modelos na
// inicialização, "Testar conexão" e retomada automática das missões que
// pausaram esperando cota gratuita. SOMENTE NO SERVIDOR.
import { randomUUID } from "node:crypto";
import { prisma } from "@/persistence/db";
import { createAdapter } from "@/providers/adapters";
import { ALL_PROVIDERS, PROVIDERS, type ProviderId } from "@/providers/catalog";
import { sharedRegistry } from "@/providers/control";
import { currentLlmConfig, resolveProfile } from "@/providers/settings";
import { ProviderCallError } from "@/providers/types";
import { ensureLlmSettings, healthData, prismaCallLogger } from "@/lib/llm-server";
import { CONFIG_CAUSES, estimateRetry } from "@/providers/diagnosis";
import { quotaDayStart, workClassOf, type WorkClass } from "@/providers/budget";
import type { HealthPatch } from "@/providers/router";

export interface ConnectionResult {
  provider: ProviderId;
  ok: boolean;
  status: string;
  latencyMs: number;
  message: string;
  models: Record<string, boolean> | null;
}

/** Confere se os modelos configurados existem na lista do provedor (não gasta cota de geração). */
export async function validateModels(provider: ProviderId): Promise<Record<string, boolean> | null> {
  const cfg = currentLlmConfig();
  const key = cfg.keys[provider]?.value;
  if (!key) return null;
  const wanted = [...new Set([cfg.models[provider].main, cfg.models[provider].fast, ...Object.values(cfg.paidRouting).filter((r) => r.provider === provider).map((r) => r.model)])];
  try {
    const list = await createAdapter(provider, key).listModels(AbortSignal.timeout(15_000));
    // openrouter/free é um roteador do próprio OpenRouter (não aparece na lista)
    const has = (m: string) => list.includes(m) || (provider === "openrouter" && (m === "openrouter/free" || m.endsWith(":free") && list.includes(m)));
    const models = Object.fromEntries(wanted.map((m) => [m, has(m)]));
    const missing = Object.entries(models).filter(([, ok]) => !ok).map(([m]) => m);
    const now = new Date();
    if (missing.length) {
      const data = { status: "misconfigured", lastCheckAt: now, models, lastError: `Modelo(s) não encontrado(s) na conta: ${missing.join(", ")}`, lastErrorCause: "model_unavailable", lastErrorAt: now, lastModel: missing[0], breakerKind: "misconfigured", retryAt: null, retrySource: null };
      await prisma.providerHealth.upsert({ where: { provider }, create: { provider, ...data }, update: data });
      return models;
    }
    // Listar modelos não gasta cota de geração: não prova que a cota voltou.
    // Espera de cota/queda ainda vigente continua como está.
    const cur = await prisma.providerHealth.findUnique({ where: { provider }, select: { status: true, cooldownUntil: true } });
    const waiting = !!cur && (cur.status === "quota" || cur.status === "down") && !!cur.cooldownUntil && cur.cooldownUntil > now;
    await prisma.providerHealth.upsert({
      where: { provider },
      create: { provider, status: "ok", lastCheckAt: now, models, lastError: null },
      update: waiting ? { lastCheckAt: now, models } : { status: "ok", lastCheckAt: now, models, lastError: null, breakerKind: null },
    });
    return models;
  } catch (e) {
    const err = e instanceof ProviderCallError ? e : new ProviderCallError("unavailable", (e as Error).message);
    const patch = failurePatch(provider, err, null);
    await prisma.providerHealth.upsert({ where: { provider }, create: { provider, ...healthData(patch) }, update: healthData(patch) });
    return null;
  }
}

/** Chamada mínima ao modelo principal do provedor (consome um pouco de cota). */
export async function testConnection(provider: ProviderId, by: string): Promise<ConnectionResult> {
  await ensureLlmSettings(true);
  const cfg = currentLlmConfig();
  const def = PROVIDERS[provider];
  const key = cfg.keys[provider]?.value;
  if (!key) return { provider, ok: false, status: "unknown", latencyMs: 0, message: `${def.name}: chave não configurada.`, models: null };
  if (def.kind === "paid" && !cfg.allowPaid) {
    prismaCallLogger.log(logEntry(provider, cfg.models[provider].main, "BLOCKED", 0, "paid_blocked", "Teste de modelo pago bloqueado: ALLOW_PAID_MODELS=false."));
    return { provider, ok: false, status: "unknown", latencyMs: 0, message: "Modelo pago bloqueado: ALLOW_PAID_MODELS=false no servidor. Nada foi enviado.", models: null };
  }
  const models = await validateModels(provider);
  const model = cfg.models[provider].main;
  const t0 = Date.now();
  try {
    const r = await createAdapter(provider, key).chat({ model, system: "Teste de conexão do AgentHub.", prompt: "Responda apenas: OK", maxTokens: 8, signal: AbortSignal.timeout(30_000) });
    const latencyMs = Date.now() - t0;
    prismaCallLogger.log({ ...logEntry(provider, r.model, "SUCCESS", latencyMs, null, null), inputTokens: r.inputTokens, outputTokens: r.outputTokens });
    const missing = models ? Object.entries(models).filter(([, ok]) => !ok).map(([m]) => m) : [];
    const status = missing.length ? "misconfigured" : "ok";
    await prisma.providerHealth.upsert({
      where: { provider },
      create: { provider, status, lastCheckAt: new Date(), lastOkAt: new Date(), lastError: missing.length ? `Modelo(s) não encontrado(s): ${missing.join(", ")}` : null },
      update: { status, lastCheckAt: new Date(), lastOkAt: new Date(), lastModel: r.model, lastError: missing.length ? `Modelo(s) não encontrado(s): ${missing.join(", ")}` : null, ...(missing.length ? { lastErrorCause: "model_unavailable", lastErrorAt: new Date() } : {}), cooldownUntil: null, retryAt: null, retrySource: null, breakerKind: null, breakerReason: null },
    });
    sharedRegistry().release(provider);
    await prisma.event.create({ data: { type: "PROVIDER_TESTED", summary: `${by} testou a conexão com ${def.name}: ok (${latencyMs} ms).` } });
    return {
      provider,
      ok: true,
      status,
      latencyMs,
      message: missing.length ? `Conectou, mas não achei na conta: ${missing.join(", ")}. Ajuste o modelo.` : `Conectado: ${r.model} respondeu em ${latencyMs} ms.`,
      models,
    };
  } catch (e) {
    const err = e instanceof ProviderCallError ? e : new ProviderCallError("unavailable", (e as Error).message);
    const latencyMs = Date.now() - t0;
    prismaCallLogger.log({ ...logEntry(provider, model, "ERROR", latencyMs, err.kind, err.message, err.status), errorCause: err.cause });
    const patch = failurePatch(provider, err, model);
    const status = patch.status;
    await prisma.providerHealth.upsert({ where: { provider }, create: { provider, ...healthData(patch) }, update: healthData(patch) });
    await prisma.event.create({ data: { type: "PROVIDER_TESTED", summary: `${by} testou a conexão com ${def.name}: ${err.message}` } });
    return { provider, ok: false, status, latencyMs, message: err.message, models };
  }
}

/** Diagnóstico de uma falha do teste/validação (mesmos campos que o roteador grava). */
export function failurePatch(provider: string, err: ProviderCallError, model: string | null, now = Date.now()): HealthPatch {
  const config = CONFIG_CAUSES.includes(err.cause);
  const status = config ? "misconfigured" : err.kind === "quota" ? "quota" : "down";
  const est = err.retryAfterMs !== null ? now + err.retryAfterMs : estimateRetry(provider, err.cause, now);
  return {
    status,
    error: err.message,
    cause: err.cause,
    httpStatus: err.status,
    model,
    retryAt: config || est === null ? null : new Date(est),
    retrySource: config || est === null ? null : err.retryAfterMs !== null ? "provider" : "estimate",
  };
}

function logEntry(provider: string, model: string, status: "SUCCESS" | "ERROR" | "BLOCKED", latencyMs: number, errorKind: string | null, error: string | null, httpStatus: number | null = null) {
  return {
    callId: randomUUID(),
    missionId: null,
    taskId: null,
    agentSlug: null,
    purpose: "health",
    profile: resolveProfile(currentLlmConfig()).profile,
    provider,
    model,
    status,
    errorKind,
    httpStatus,
    error,
    isFallback: false,
    retryIndex: 0,
    repair: false,
    cached: false,
    latencyMs,
    waitMs: 0,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    contextTrimmed: 0,
  };
}

/** Retoma missões pausadas por cota quando a previsão chega. */
export async function resumeQuotaWaits(now = new Date()): Promise<number> {
  const due = await prisma.mission.findMany({ where: { status: "PAUSED", resumeAt: { lte: now }, waitReason: { not: null } }, select: { id: true, title: true } });
  if (!due.length) return 0;
  const { runInBackground } = await import("@/lib/runtime");
  for (const m of due) {
    const r = await prisma.mission.updateMany({ where: { id: m.id, status: "PAUSED" }, data: { resumeAt: null, waitReason: null } });
    if (!r.count) continue;
    await prisma.event.create({ data: { missionId: m.id, type: "QUOTA_RESUMED", summary: "Cota gratuita deve ter voltado: missão retomada automaticamente." } });
    runInBackground(m.id, { byUser: false });
  }
  return due.length;
}

/**
 * Depois de reiniciar, o breaker em memória começa vazio: sem isto o processo
 * novo voltaria a martelar um provedor que ainda está sem cota. Só cota/queda
 * com prazo futuro voltam; configuração errada é revalidada pelo boot.
 */
export function rehydrateBreakers(
  rows: { provider: string; status: string; cooldownUntil: Date | null; breakerReason: string | null; lastError: string | null }[],
  reg: { open(provider: string, ms: number, kind: "quota" | "down", reason: string): void },
  now = Date.now(),
): number {
  let n = 0;
  for (const r of rows) {
    if (r.status !== "quota" && r.status !== "down") continue;
    const until = r.cooldownUntil?.getTime() ?? 0;
    if (until <= now) continue;
    reg.open(r.provider, until - now, r.status, r.breakerReason ?? r.lastError ?? r.status);
    n++;
  }
  return n;
}

type HealthRow = { provider: string; status: string; cooldownUntil: Date | null; breakerReason: string | null; lastError: string | null; lastOkAt?: Date | null };

/**
 * Sincroniza o breaker deste host com o que os outros hosts gravaram em
 * ProviderHealth (a cada 30 s): cota/queda vigente descoberta por outro host
 * abre aqui também (sem martelar o provedor); "ok" gravado DEPOIS que este
 * breaker abriu libera aqui. Configuração errada não é copiada (cada host revalida).
 */
export function syncBreakers(
  rows: HealthRow[],
  reg: { breakers: Map<string, { until: number; kind: string; since?: number }>; open(provider: string, ms: number, kind: "quota" | "down", reason: string): void; release(provider: string | null): void },
  now = Date.now(),
): { opened: number; released: number } {
  let opened = 0;
  let released = 0;
  for (const r of rows) {
    const local = reg.breakers.get(r.provider);
    const until = r.cooldownUntil?.getTime() ?? 0;
    if ((r.status === "quota" || r.status === "down") && until > now) {
      if (!local || (local.kind !== "misconfigured" && local.until < until - 1_000)) {
        reg.open(r.provider, until - now, r.status, r.breakerReason ?? r.lastError ?? r.status);
        opened++;
      }
    } else if (r.status === "ok" && local && local.kind !== "misconfigured" && r.lastOkAt && r.lastOkAt.getTime() > (local.since ?? Number.MAX_SAFE_INTEGER)) {
      reg.release(r.provider);
      released++;
    }
  }
  return { opened, released };
}

/** Breakers + consumo do dia vindos do banco (todos os hosts gravam lá). */
async function syncProviderState() {
  const rows = await prisma.providerHealth.findMany({ select: { provider: true, status: true, cooldownUntil: true, breakerReason: true, lastError: true, lastOkAt: true } });
  syncBreakers(rows, sharedRegistry());
  const usage = await quotaUsageToday();
  for (const [id, byClass] of Object.entries(usage)) sharedRegistry().ledger.seed(id, byClass);
}

/** Chamadas reais (sem cache) do dia de cota de cada provedor gratuito, por tipo de trabalho. */
export async function quotaUsageToday(now = Date.now()): Promise<Record<string, Record<WorkClass, number>>> {
  const free = ALL_PROVIDERS.filter((id) => PROVIDERS[id].kind === "free");
  // Cada provedor tem o próprio dia de cota (Gemini vira à meia-noite do Pacífico).
  const out: Record<string, Record<WorkClass, number>> = {};
  for (const id of free) out[id] = { security: 0, approval: 0, general: 0 };
  const exact = await Promise.all(
    free.map((id) => prisma.llmCall.groupBy({ by: ["purpose"], where: { provider: id, createdAt: { gte: new Date(quotaDayStart(id, now)) }, cached: false, status: { in: ["SUCCESS", "ERROR"] } }, _count: { _all: true } })),
  );
  free.forEach((id, i) => {
    for (const r of exact[i]) out[id][workClassOf(r.purpose)] += r._count._all;
  });
  return out;
}

const g = globalThis as unknown as { __agenthubLlmJobs?: NodeJS.Timeout };

export function startLlmJobs() {
  if (g.__agenthubLlmJobs) return;
  void (async () => {
    await ensureLlmSettings(true);
    const cfg = currentLlmConfig();
    const r = resolveProfile(cfg);
    console.log(`[ia] perfil ${r.profile}${r.note ? ` (${r.note})` : ""}; provedores gratuitos com chave: ${r.freeReady.join(", ") || "nenhum"}.`);
    try {
      const rows = await prisma.providerHealth.findMany({ select: { provider: true, status: true, cooldownUntil: true, breakerReason: true, lastError: true } });
      const n = rehydrateBreakers(rows, sharedRegistry());
      if (n) console.log(`[ia] ${n} provedor(es) continuam em espera de cota/queda após reinício.`);
    } catch (e) {
      console.error("[ia] reidratar breakers:", (e as Error).message);
    }
    try {
      const usage = await quotaUsageToday();
      for (const [id, byClass] of Object.entries(usage)) sharedRegistry().ledger.seed(id, byClass);
    } catch (e) {
      console.error("[ia] reidratar consumo do dia:", (e as Error).message);
    }
    for (const id of ALL_PROVIDERS) if (cfg.keys[id] && (PROVIDERS[id].kind === "free" || cfg.allowPaid)) await validateModels(id).catch(() => null);
  })();
  g.__agenthubLlmJobs = setInterval(() => {
    // Vários hosts: o que um descobriu sobre cota/queda vale para todos.
    void syncProviderState().catch((e) => console.error("[ia] sincronizar provedores entre hosts:", (e as Error).message));
    void ensureLlmSettings().then(() => resumeQuotaWaits()).catch((e) => console.error("[ia] retomada por cota:", (e as Error).message));
    // Fila de reanálise do Rex/Bia (execuções de segurança que fecharam sem IA).
    void import("@/security/ai-retry")
      .then((m) => m.resumeAiRetries())
      .catch((e) => console.error("[seguranca] fila de reanálise:", (e as Error).message));
  }, 30_000);
  g.__agenthubLlmJobs.unref?.();
}
