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
import { ensureLlmSettings, prismaCallLogger } from "@/lib/llm-server";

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
    await prisma.providerHealth.upsert({
      where: { provider },
      create: { provider, status: missing.length ? "misconfigured" : "ok", lastCheckAt: new Date(), models, lastError: missing.length ? `Modelo(s) não encontrado(s) na conta: ${missing.join(", ")}` : null },
      update: { status: missing.length ? "misconfigured" : "ok", lastCheckAt: new Date(), models, lastError: missing.length ? `Modelo(s) não encontrado(s) na conta: ${missing.join(", ")}` : null },
    });
    return models;
  } catch (e) {
    const err = e as ProviderCallError;
    const status = err.kind === "auth" ? "misconfigured" : err.kind === "quota" ? "quota" : "down";
    await prisma.providerHealth.upsert({
      where: { provider },
      create: { provider, status, lastCheckAt: new Date(), lastError: err.message },
      update: { status, lastCheckAt: new Date(), lastError: err.message },
    });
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
      update: { status, lastCheckAt: new Date(), lastOkAt: new Date(), lastError: missing.length ? `Modelo(s) não encontrado(s): ${missing.join(", ")}` : null, cooldownUntil: null },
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
    prismaCallLogger.log(logEntry(provider, model, "ERROR", latencyMs, err.kind, err.message, err.status));
    const status = err.kind === "auth" || err.kind === "model_not_found" ? "misconfigured" : err.kind === "quota" ? "quota" : "down";
    await prisma.providerHealth.upsert({
      where: { provider },
      create: { provider, status, lastCheckAt: new Date(), lastError: err.message },
      update: { status, lastCheckAt: new Date(), lastError: err.message },
    });
    await prisma.event.create({ data: { type: "PROVIDER_TESTED", summary: `${by} testou a conexão com ${def.name}: ${err.message}` } });
    return { provider, ok: false, status, latencyMs, message: err.message, models };
  }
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
    runInBackground(m.id);
  }
  return due.length;
}

const g = globalThis as unknown as { __agenthubLlmJobs?: NodeJS.Timeout };

export function startLlmJobs() {
  if (g.__agenthubLlmJobs) return;
  void (async () => {
    await ensureLlmSettings(true);
    const cfg = currentLlmConfig();
    const r = resolveProfile(cfg);
    console.log(`[ia] perfil ${r.profile}${r.note ? ` (${r.note})` : ""}; provedores gratuitos com chave: ${r.freeReady.join(", ") || "nenhum"}.`);
    for (const id of ALL_PROVIDERS) if (cfg.keys[id] && (PROVIDERS[id].kind === "free" || cfg.allowPaid)) await validateModels(id).catch(() => null);
  })();
  g.__agenthubLlmJobs = setInterval(() => {
    void ensureLlmSettings().then(() => resumeQuotaWaits()).catch((e) => console.error("[ia] retomada por cota:", (e as Error).message));
  }, 30_000);
  g.__agenthubLlmJobs.unref?.();
}
