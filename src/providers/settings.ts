// Configuração dos provedores de IA: valores do ambiente + ajustes feitos na
// tela "Provedores de IA" (gravados no banco, com prioridade sobre o ambiente).
// Este módulo é puro (sem banco): o carregamento fica em settings-store.ts.
import { DEFAULT_MISSION_CEILINGS } from "@/domain/types";
import { DEFAULT_DAILY_CALLS } from "./budget";
import {
  ALL_PROVIDERS,
  DEFAULT_PAID_ROUTING,
  DEFAULT_ROUTING,
  FREE_PROVIDERS,
  PROVIDERS,
  isProviderId,
  parseRoute,
  type PaidRoute,
  type ProviderId,
  type RouteEntry,
} from "./catalog";

export type Profile = "mock" | "free" | "paid";

export interface ModelPrice {
  inputPerMTok: number;
  outputPerMTok: number;
}

/** O que a tela pode alterar (tudo opcional: ausente = valor do ambiente/padrão). */
export interface StoredLlmSettings {
  profile?: Profile | null;
  models?: Partial<Record<ProviderId, { main?: string; fast?: string }>>;
  routing?: Record<string, unknown>;
  paidRouting?: Record<string, PaidRoute | null>;
  rates?: Partial<Record<ProviderId, { rpm?: number; concurrency?: number }>>;
  ceilings?: Partial<typeof DEFAULT_MISSION_CEILINGS>;
  maxInputChars?: number;
  callTimeoutMs?: number;
  paidBudgetUsdPerMission?: number;
  prices?: Record<string, ModelPrice>;
  /** 1ª ativação do perfil pago aprovada pelo usuário */
  paidApproval?: { by: string; at: string } | null;
}

export interface KeyInfo {
  value: string;
  source: "painel" | "ambiente";
}

export interface LlmConfig {
  requestedProfile: Profile | null;
  models: Record<ProviderId, { main: string; fast: string }>;
  routing: Record<string, RouteEntry[]>;
  paidRouting: Record<string, PaidRoute>;
  rates: Record<ProviderId, { rpm: number; concurrency: number }>;
  /** teto diário estimado de chamadas no plano gratuito (0 = sem teto) */
  dailyCalls: Record<ProviderId, number>;
  /** % do teto diário guardada para segurança e aprovações */
  reservePct: number;
  ceilings: typeof DEFAULT_MISSION_CEILINGS;
  maxInputChars: number;
  callTimeoutMs: number;
  allowPaid: boolean;
  paidBudgetUsdPerMission: number;
  paidApproval: { by: string; at: string } | null;
  prices: Record<string, ModelPrice>;
  keys: Partial<Record<ProviderId, KeyInfo>>;
}

export interface ResolvedProfile {
  profile: Profile;
  /** por que o perfil efetivo difere do pedido (mostrado na tela) */
  note: string | null;
  /** provedores gratuitos com chave */
  freeReady: ProviderId[];
  paidReady: boolean;
  /** motivos pelos quais o pago está bloqueado */
  paidBlockers: string[];
}

const num = (v: unknown, fallback: number, min = 0, max = Number.MAX_SAFE_INTEGER) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= min ? Math.min(max, n) : fallback;
};
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

function parseProfile(v: unknown): Profile | null {
  const s = typeof v === "string" ? v.trim().toLowerCase() : "";
  return s === "mock" || s === "free" || s === "paid" ? s : null;
}

function parsePrices(raw: string | undefined): Record<string, ModelPrice> {
  if (!raw) return {};
  try {
    const obj = JSON.parse(raw) as Record<string, ModelPrice>;
    return Object.fromEntries(
      Object.entries(obj).filter(([, p]) => Number.isFinite(p?.inputPerMTok) && Number.isFinite(p?.outputPerMTok)),
    );
  } catch {
    return {};
  }
}

/** Monta a configuração efetiva: padrão < ambiente < tela. */
export function buildLlmConfig(env: NodeJS.ProcessEnv, stored: StoredLlmSettings = {}, storedKeys: Partial<Record<ProviderId, string>> = {}): LlmConfig {
  const models = {} as LlmConfig["models"];
  const rates = {} as LlmConfig["rates"];
  const dailyCalls = {} as LlmConfig["dailyCalls"];
  const keys: LlmConfig["keys"] = {};
  for (const id of ALL_PROVIDERS) {
    const def = PROVIDERS[id];
    const sm = stored.models?.[id];
    models[id] = {
      main: str(sm?.main) ?? str(env[def.modelEnv.main]) ?? def.defaults.main,
      fast: str(sm?.fast) ?? str(env[def.modelEnv.fast]) ?? def.defaults.fast,
    };
    const sr = stored.rates?.[id];
    const envPrefix = `LLM_${id.toUpperCase()}`;
    rates[id] = {
      rpm: num(sr?.rpm ?? env[`${envPrefix}_RPM`], def.rpm, 1, 10_000),
      concurrency: num(sr?.concurrency ?? env[`${envPrefix}_CONCURRENCY`], def.concurrency, 1, 64),
    };
    dailyCalls[id] = def.kind === "free" ? num(env[`${envPrefix}_DAILY_CALLS`], DEFAULT_DAILY_CALLS[id] ?? 0, 0, 1_000_000) : 0;
    const k = str(storedKeys[id]);
    const e = str(env[def.keyEnv]);
    if (k) keys[id] = { value: k, source: "painel" };
    else if (e) keys[id] = { value: e, source: "ambiente" };
  }

  const routing: Record<string, RouteEntry[]> = { ...DEFAULT_ROUTING };
  for (const [slug, chain] of Object.entries(stored.routing ?? {})) {
    const parsed = parseRoute(chain);
    if (parsed.length) routing[slug] = parsed;
  }
  const paidRouting: Record<string, PaidRoute> = { ...DEFAULT_PAID_ROUTING };
  for (const [slug, r] of Object.entries(stored.paidRouting ?? {})) {
    if (!r) delete paidRouting[slug];
    else if (isProviderId(r.provider) && PROVIDERS[r.provider].kind === "paid" && str(r.model)) paidRouting[slug] = { provider: r.provider, model: r.model.trim() };
  }

  const c = stored.ceilings ?? {};
  const ceilings = {
    maxCalls: num(c.maxCalls ?? env.MISSION_MAX_CALLS, DEFAULT_MISSION_CEILINGS.maxCalls, 1),
    maxCallsPerAgent: num(c.maxCallsPerAgent ?? env.MISSION_MAX_CALLS_PER_AGENT, DEFAULT_MISSION_CEILINGS.maxCallsPerAgent, 1),
    maxInputTokens: num(c.maxInputTokens ?? env.MISSION_MAX_INPUT_TOKENS, DEFAULT_MISSION_CEILINGS.maxInputTokens, 1000),
    maxOutputTokens: num(c.maxOutputTokens ?? env.MISSION_MAX_OUTPUT_TOKENS, DEFAULT_MISSION_CEILINGS.maxOutputTokens, 500),
    maxMinutes: num(c.maxMinutes ?? env.MISSION_MAX_MINUTES, DEFAULT_MISSION_CEILINGS.maxMinutes, 1),
  };

  return {
    requestedProfile: parseProfile(stored.profile) ?? parseProfile(env.LLM_PROFILE),
    models,
    routing,
    paidRouting,
    rates,
    dailyCalls,
    reservePct: num(env.LLM_FREE_RESERVE_PCT, 30, 0, 90),
    ceilings,
    maxInputChars: num(stored.maxInputChars ?? env.LLM_MAX_INPUT_CHARS, 24_000, 2_000, 400_000),
    callTimeoutMs: num(stored.callTimeoutMs ?? env.LLM_CALL_TIMEOUT_MS, 45_000, 5_000, 600_000),
    // Ligar o pago é decisão de servidor: só pela variável de ambiente.
    allowPaid: (env.ALLOW_PAID_MODELS ?? "").trim().toLowerCase() === "true",
    paidBudgetUsdPerMission: num(stored.paidBudgetUsdPerMission ?? env.PAID_BUDGET_USD_PER_MISSION, 0, 0, 10_000),
    paidApproval: stored.paidApproval ?? null,
    prices: { ...parsePrices(env.LLM_PRICES_JSON), ...(stored.prices ?? {}) },
    keys,
  };
}

/** Perfil efetivo: gratuito por padrão quando há chave; pago só com todas as condições. */
export function resolveProfile(cfg: LlmConfig): ResolvedProfile {
  const freeReady = FREE_PROVIDERS.filter((p) => cfg.keys[p]);
  const paidBlockers: string[] = [];
  if (!cfg.allowPaid) paidBlockers.push("ALLOW_PAID_MODELS não está true no servidor");
  if (!(cfg.paidBudgetUsdPerMission > 0)) paidBlockers.push("orçamento por missão (PAID_BUDGET_USD_PER_MISSION) é zero");
  const paidUsed = Object.values(cfg.paidRouting);
  if (!paidUsed.length) paidBlockers.push("nenhum agente tem modelo pago definido");
  for (const r of paidUsed) {
    if (!cfg.keys[r.provider]) paidBlockers.push(`chave de ${PROVIDERS[r.provider].name} não configurada`);
    if (!cfg.prices[r.model]) paidBlockers.push(`preço por milhão de tokens de ${r.model} não definido`);
  }
  if (!cfg.paidApproval) paidBlockers.push("primeira ativação ainda não aprovada por você");
  const paidReady = paidBlockers.length === 0;
  const uniqueBlockers = [...new Set(paidBlockers)];

  const requested = cfg.requestedProfile ?? (freeReady.length ? "free" : "mock");
  if (requested === "mock") {
    // Automático sem nenhuma chave: explica por que está em simulação.
    const note = cfg.requestedProfile === null ? "Nenhuma chave gratuita configurada (Gemini, Groq ou OpenRouter): o AgentHub continua em modo simulação." : null;
    return { profile: "mock", note, freeReady, paidReady, paidBlockers: uniqueBlockers };
  }
  if (requested === "paid") {
    if (paidReady) return { profile: "paid", note: null, freeReady, paidReady, paidBlockers: [] };
    if (freeReady.length) return { profile: "free", note: `Perfil pago bloqueado: ${uniqueBlockers.join("; ")}. Usando só gratuitos.`, freeReady, paidReady, paidBlockers: uniqueBlockers };
    return { profile: "mock", note: `Perfil pago bloqueado (${uniqueBlockers.join("; ")}) e nenhuma chave gratuita configurada: modo simulação.`, freeReady, paidReady, paidBlockers: uniqueBlockers };
  }
  if (!freeReady.length) {
    return { profile: "mock", note: "Nenhuma chave gratuita configurada (Gemini, Groq ou OpenRouter): o AgentHub continua em modo simulação.", freeReady, paidReady, paidBlockers: uniqueBlockers };
  }
  return { profile: "free", note: null, freeReady, paidReady, paidBlockers: uniqueBlockers };
}

export function priceFor(cfg: LlmConfig, provider: ProviderId, model: string): ModelPrice | null {
  if (PROVIDERS[provider].kind === "free") return { inputPerMTok: 0, outputPerMTok: 0 };
  return cfg.prices[model] ?? null;
}

// ---------------------------------------------------------------- cache em memória
// Preenchido por settings-store.ts (servidor) e lido de forma síncrona pela fábrica.
const g = globalThis as unknown as { __agenthubLlmConfig?: { stored: StoredLlmSettings; keys: Partial<Record<ProviderId, string>>; at: number } };

export function setCachedLlmSettings(stored: StoredLlmSettings, keys: Partial<Record<ProviderId, string>>) {
  g.__agenthubLlmConfig = { stored, keys, at: Date.now() };
}

export function cachedLlmSettings() {
  return g.__agenthubLlmConfig ?? null;
}

export function currentLlmConfig(env: NodeJS.ProcessEnv = process.env): LlmConfig {
  const c = cachedLlmSettings();
  return buildLlmConfig(env, c?.stored ?? {}, c?.keys ?? {});
}
