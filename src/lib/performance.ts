// Consultas do painel Performance: por provedor/modelo, por agente e por
// missão, a partir do registro de cada chamada (LlmCall) e das missões.
// SOMENTE NO SERVIDOR.
import { prisma } from "@/persistence/db";

export type Period = "24h" | "7d" | "30d";
export const PERIOD_MS: Record<Period, number> = { "24h": 24 * 3600_000, "7d": 7 * 86_400_000, "30d": 30 * 86_400_000 };
export const PERIOD_LABEL: Record<Period, string> = { "24h": "últimas 24 h", "7d": "últimos 7 dias", "30d": "últimos 30 dias" };

export interface PerfFilter {
  period: Period;
  missionId?: string | null;
  agentSlug?: string | null;
}

export interface PerfRow {
  key: string;
  label: string;
  /** requisições enviadas (sucesso + erro) */
  calls: number;
  success: number;
  successRate: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
  inputTokens: number;
  outputTokens: number;
  retries: number;
  fallbacks: number;
  quotaErrors: number;
  errors: number;
  blocked: number;
  cached: number;
  missions: number;
}

export function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[idx];
}

type CallRow = {
  provider: string;
  model: string;
  agentSlug: string | null;
  missionId: string | null;
  status: string;
  errorKind: string | null;
  isFallback: boolean;
  retryIndex: number;
  cached: boolean;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
};

function aggregate(rows: CallRow[], keyOf: (r: CallRow) => string, labelOf: (k: string) => string): PerfRow[] {
  const groups = new Map<string, CallRow[]>();
  for (const r of rows) {
    const k = keyOf(r);
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  return [...groups.entries()]
    .map(([key, list]) => {
      const sent = list.filter((r) => (r.status === "SUCCESS" && !r.cached) || r.status === "ERROR");
      const ok = list.filter((r) => r.status === "SUCCESS" && !r.cached);
      const lat = ok.map((r) => r.latencyMs);
      return {
        key,
        label: labelOf(key),
        calls: sent.length,
        success: ok.length,
        successRate: sent.length ? ok.length / sent.length : 0,
        avgLatencyMs: lat.length ? Math.round(lat.reduce((a, b) => a + b, 0) / lat.length) : 0,
        p95LatencyMs: percentile(lat, 95),
        inputTokens: list.reduce((a, r) => a + r.inputTokens, 0),
        outputTokens: list.reduce((a, r) => a + r.outputTokens, 0),
        retries: list.filter((r) => r.retryIndex > 0).length,
        fallbacks: ok.filter((r) => r.isFallback).length,
        quotaErrors: list.filter((r) => r.errorKind === "quota").length,
        errors: list.filter((r) => r.status === "ERROR").length,
        blocked: list.filter((r) => r.status === "BLOCKED").length,
        cached: list.filter((r) => r.cached).length,
        missions: new Set(list.map((r) => r.missionId).filter(Boolean)).size,
      };
    })
    .sort((a, b) => b.calls - a.calls);
}

export async function performanceData(f: PerfFilter) {
  const since = new Date(Date.now() - PERIOD_MS[f.period]);
  const where = {
    createdAt: { gte: since },
    benchmarkId: null,
    purpose: { not: "health" },
    ...(f.missionId ? { missionId: f.missionId } : {}),
    ...(f.agentSlug ? { agentSlug: f.agentSlug } : {}),
  };
  const [rows, agents, missions] = await Promise.all([
    prisma.llmCall.findMany({
      where,
      select: { provider: true, model: true, agentSlug: true, missionId: true, status: true, errorKind: true, isFallback: true, retryIndex: true, cached: true, latencyMs: true, inputTokens: true, outputTokens: true, purpose: true },
      take: 50_000,
      orderBy: { createdAt: "desc" },
    }),
    prisma.agent.findMany({ select: { slug: true, name: true }, orderBy: { order: "asc" } }),
    prisma.mission.findMany({
      where: f.missionId ? { id: f.missionId } : { createdAt: { gte: since } },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: { id: true, title: true, status: true, provider: true, calls: true, inputTokens: true, outputTokens: true, modelMs: true, totalCostUsd: true, startedAt: true, completedAt: true, createdAt: true },
    }),
  ]);
  const agentName = new Map(agents.map((a) => [a.slug, a.name]));
  const byModel = aggregate(rows, (r) => `${r.provider} · ${r.model}`, (k) => k);
  const byAgent = aggregate(rows, (r) => r.agentSlug ?? "(sem agente)", (k) => agentName.get(k) ?? k);

  const missionIds = missions.map((m) => m.id);
  const perMission = missionIds.length
    ? await prisma.llmCall.groupBy({ by: ["missionId", "errorKind", "isFallback", "status"], where: { missionId: { in: missionIds } }, _count: { _all: true } })
    : [];
  const waits = missionIds.length ? await prisma.run.groupBy({ by: ["missionId"], where: { missionId: { in: missionIds } }, _sum: { quotaWaitMs: true, retries: true } }) : [];
  const missionRows = missions.map((m) => {
    const g = perMission.filter((x) => x.missionId === m.id);
    const count = (fn: (x: (typeof g)[number]) => boolean) => g.filter(fn).reduce((a, x) => a + x._count._all, 0);
    const w = waits.find((x) => x.missionId === m.id);
    return {
      id: m.id,
      title: m.title,
      status: m.status,
      provider: m.provider,
      calls: m.calls,
      inputTokens: m.inputTokens,
      outputTokens: m.outputTokens,
      modelMinutes: m.modelMs / 60_000,
      wallMinutes: m.startedAt ? ((m.completedAt ?? new Date()).getTime() - m.startedAt.getTime()) / 60_000 : 0,
      costUsd: m.totalCostUsd,
      fallbacks: count((x) => x.isFallback && x.status === "SUCCESS"),
      quotaErrors: count((x) => x.errorKind === "quota"),
      quotaWaitMs: w?._sum.quotaWaitMs ?? 0,
      completed: m.status === "COMPLETED",
    };
  });

  const sent = rows.filter((r) => (r.status === "SUCCESS" && !r.cached) || r.status === "ERROR");
  const ok = rows.filter((r) => r.status === "SUCCESS" && !r.cached);
  const lat = ok.map((r) => r.latencyMs);
  const totals = {
    calls: sent.length,
    successRate: sent.length ? ok.length / sent.length : 0,
    avgLatencyMs: lat.length ? Math.round(lat.reduce((a, b) => a + b, 0) / lat.length) : 0,
    p95LatencyMs: percentile(lat, 95),
    tokens: rows.reduce((a, r) => a + r.inputTokens + r.outputTokens, 0),
    fallbacks: ok.filter((r) => r.isFallback).length,
    quotaErrors: rows.filter((r) => r.errorKind === "quota").length,
    blocked: rows.filter((r) => r.status === "BLOCKED").length,
    missionsCompleted: missionRows.filter((m) => m.completed).length,
  };
  const stages = tokensByStage(rows, agentName);
  return { totals, byModel, byAgent, stages, missions: missionRows, agents, simulated: rows.length > 0 && rows.every((r) => r.provider === "mock") };
}

export const STAGE_LABEL: Record<string, string> = {
  plan: "Planejamento",
  execute: "Execução de tarefas",
  review: "Revisão de tarefas",
  code_review: "Revisão de código",
  consolidate: "Consolidação",
  red_team: "Ataque (Rex)",
  triage: "Triagem (Bia)",
};

export interface StageTokens {
  agent: string;
  stage: string;
  label: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  tokens: number;
  /** fatia do total de tokens da missão (0–100) */
  share: number;
  top: boolean;
}

/** Tokens por agente e etapa, do mais caro para o mais barato; marca a etapa mais cara. */
export function tokensByStage(calls: { agentSlug: string | null; purpose: string | null; inputTokens: number; outputTokens: number; status: string }[], names: Map<string, string> = new Map()): StageTokens[] {
  const acc = new Map<string, StageTokens>();
  let total = 0;
  for (const c of calls) {
    if (c.status !== "SUCCESS" && c.status !== "ERROR") continue;
    const agent = c.agentSlug ? (names.get(c.agentSlug) ?? c.agentSlug) : "—";
    const stage = c.purpose ?? "outro";
    const key = `${agent}|${stage}`;
    const cur = acc.get(key) ?? { agent, stage, label: STAGE_LABEL[stage] ?? stage, calls: 0, inputTokens: 0, outputTokens: 0, tokens: 0, share: 0, top: false };
    cur.calls += 1;
    cur.inputTokens += c.inputTokens;
    cur.outputTokens += c.outputTokens;
    cur.tokens += c.inputTokens + c.outputTokens;
    total += c.inputTokens + c.outputTokens;
    acc.set(key, cur);
  }
  const rows = [...acc.values()].sort((a, b) => b.tokens - a.tokens);
  for (const r of rows) r.share = total ? Math.round((r.tokens / total) * 1000) / 10 : 0;
  if (rows[0] && rows[0].tokens > 0) rows[0].top = true;
  return rows;
}

/** Linha do tempo de uma missão: por agente e chamada a chamada. */
export async function missionTimeline(missionId: string) {
  const [calls, agents, runs] = await Promise.all([
    prisma.llmCall.findMany({ where: { missionId }, orderBy: { createdAt: "asc" }, take: 2000 }),
    prisma.agent.findMany({ select: { slug: true, name: true, avatarColor: true, id: true } }),
    prisma.run.findMany({ where: { missionId }, orderBy: { startedAt: "asc" }, select: { agentId: true, kind: true, durationMs: true, startedAt: true, status: true, provider: true, model: true, fallbacks: true, retries: true, quotaWaitMs: true, errorKind: true, cached: true } }),
  ]);
  const bySlug = new Map(agents.map((a) => [a.slug, a]));
  const byId = new Map(agents.map((a) => [a.id, a]));
  const perAgent = new Map<string, { name: string; color: string; ms: number; calls: number; runs: number; models: Set<string>; fallbacks: number; quota: number; waitMs: number }>();
  for (const r of runs) {
    const a = byId.get(r.agentId);
    if (!a) continue;
    const cur = perAgent.get(a.slug) ?? { name: a.name, color: a.avatarColor, ms: 0, calls: 0, runs: 0, models: new Set<string>(), fallbacks: 0, quota: 0, waitMs: 0 };
    cur.ms += r.durationMs;
    cur.runs += 1;
    cur.fallbacks += r.fallbacks;
    cur.waitMs += r.quotaWaitMs;
    if (r.errorKind === "quota") cur.quota += 1;
    perAgent.set(a.slug, cur);
  }
  for (const c of calls) {
    if (!c.agentSlug) continue;
    const a = bySlug.get(c.agentSlug);
    const cur = perAgent.get(c.agentSlug) ?? { name: a?.name ?? c.agentSlug, color: a?.avatarColor ?? "#64748b", ms: 0, calls: 0, runs: 0, models: new Set<string>(), fallbacks: 0, quota: 0, waitMs: 0 };
    if (c.status === "SUCCESS" || c.status === "ERROR") cur.calls += 1;
    if (c.status === "SUCCESS") cur.models.add(`${c.provider} · ${c.model}`);
    if (c.errorKind === "quota") cur.quota += 1;
    perAgent.set(c.agentSlug, cur);
  }
  return {
    stages: tokensByStage(calls, new Map(agents.map((a) => [a.slug, a.name]))),
    agents: [...perAgent.entries()].map(([slug, v]) => ({ slug, ...v, models: [...v.models] })).sort((a, b) => b.ms - a.ms),
    calls: calls.map((c) => ({
      id: c.id,
      at: c.createdAt.toISOString(),
      agent: c.agentSlug ? (bySlug.get(c.agentSlug)?.name ?? c.agentSlug) : "—",
      provider: c.provider,
      model: c.model,
      status: c.status,
      errorKind: c.errorKind,
      error: c.error,
      isFallback: c.isFallback,
      retryIndex: c.retryIndex,
      repair: c.repair,
      cached: c.cached,
      latencyMs: c.latencyMs,
      waitMs: c.waitMs,
      tokens: c.inputTokens + c.outputTokens,
      purpose: c.purpose,
    })),
  };
}

// ---------------------------------------------------------------- exportação
const csvCell = (v: unknown) => {
  const s = String(v ?? "");
  return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function performanceCsv(d: Awaited<ReturnType<typeof performanceData>>): string {
  const head = ["tipo", "chave", "chamadas", "sucesso", "taxa_sucesso", "latencia_media_ms", "latencia_p95_ms", "tokens_entrada", "tokens_saida", "retries", "fallbacks", "erros_cota", "erros", "bloqueadas", "cache", "missoes"];
  const lines = [head.join(",")];
  for (const [tipo, list] of [["modelo", d.byModel], ["agente", d.byAgent]] as const) {
    for (const r of list) {
      lines.push([tipo, r.label, r.calls, r.success, r.successRate.toFixed(3), r.avgLatencyMs, r.p95LatencyMs, r.inputTokens, r.outputTokens, r.retries, r.fallbacks, r.quotaErrors, r.errors, r.blocked, r.cached, r.missions].map(csvCell).join(","));
    }
  }
  lines.push("");
  lines.push(["missao", "status", "chamadas", "tokens_entrada", "tokens_saida", "min_modelo", "min_total", "fallbacks", "erros_cota", "espera_cota_ms", "custo_usd"].join(","));
  for (const m of d.missions) {
    lines.push([m.title, m.status, m.calls, m.inputTokens, m.outputTokens, m.modelMinutes.toFixed(2), m.wallMinutes.toFixed(2), m.fallbacks, m.quotaErrors, m.quotaWaitMs, m.costUsd.toFixed(4)].map(csvCell).join(","));
  }
  return lines.join("\n");
}

export function performanceMarkdown(d: Awaited<ReturnType<typeof performanceData>>, f: PerfFilter): string {
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const s = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  const lines = [
    `# Performance dos agentes — ${PERIOD_LABEL[f.period]}`,
    "",
    `Gerado em ${new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}${f.missionId ? ` · missão ${f.missionId}` : ""}${f.agentSlug ? ` · agente ${f.agentSlug}` : ""}${d.simulated ? " · **SIMULAÇÃO** (MockProvider)" : ""}`,
    "",
    `Chamadas: **${d.totals.calls}** · sucesso ${pct(d.totals.successRate)} · latência média ${s(d.totals.avgLatencyMs)} (p95 ${s(d.totals.p95LatencyMs)}) · tokens ${d.totals.tokens} · fallbacks ${d.totals.fallbacks} · erros de cota ${d.totals.quotaErrors} · missões concluídas ${d.totals.missionsCompleted}`,
    "",
    "## Por provedor / modelo",
    "",
    "| Provedor · modelo | Chamadas | Sucesso | Latência média | p95 | Tokens (ent/saí) | Retries | Fallbacks | Cota | Erros |",
    "|---|---|---|---|---|---|---|---|---|---|",
    ...d.byModel.map((r) => `| ${r.label} | ${r.calls} | ${pct(r.successRate)} | ${s(r.avgLatencyMs)} | ${s(r.p95LatencyMs)} | ${r.inputTokens}/${r.outputTokens} | ${r.retries} | ${r.fallbacks} | ${r.quotaErrors} | ${r.errors} |`),
    "",
    "## Por agente",
    "",
    "| Agente | Chamadas | Sucesso | Latência média | p95 | Tokens (ent/saí) | Retries | Fallbacks | Cota | Missões |",
    "|---|---|---|---|---|---|---|---|---|---|",
    ...d.byAgent.map((r) => `| ${r.label} | ${r.calls} | ${pct(r.successRate)} | ${s(r.avgLatencyMs)} | ${s(r.p95LatencyMs)} | ${r.inputTokens}/${r.outputTokens} | ${r.retries} | ${r.fallbacks} | ${r.quotaErrors} | ${r.missions} |`),
    "",
    "## Missões",
    "",
    "| Missão | Status | Chamadas | Tokens (ent/saí) | Tempo de modelo | Tempo total | Fallbacks | Erros de cota | Custo |",
    "|---|---|---|---|---|---|---|---|---|",
    ...d.missions.map((m) => `| ${m.title.replace(/\|/g, "/")} | ${m.status} | ${m.calls} | ${m.inputTokens}/${m.outputTokens} | ${m.modelMinutes.toFixed(1)} min | ${m.wallMinutes.toFixed(1)} min | ${m.fallbacks} | ${m.quotaErrors} | US$ ${m.costUsd.toFixed(4)} |`),
  ];
  return lines.join("\n");
}
