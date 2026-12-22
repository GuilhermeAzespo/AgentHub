// Catálogo dos provedores suportados. Modelos e limites são só valores
// iniciais: tudo pode ser trocado por variável de ambiente ou na tela
// "Provedores de IA" (que tem prioridade sobre o ambiente).
import routingFile from "../../config/llm-routing.json";

export type ProviderId = "gemini" | "groq" | "openrouter" | "anthropic" | "openai";
export type Tier = "main" | "fast";

export interface ProviderDef {
  id: ProviderId;
  name: string;
  /** free = tier gratuito; paid = só com ALLOW_PAID_MODELS=true + orçamento + aprovação */
  kind: "free" | "paid";
  api: "openai" | "anthropic";
  baseUrl: string;
  keyEnv: string;
  modelEnv: { main: string; fast: string };
  defaults: { main: string; fast: string };
  /** No tier gratuito, o conteúdo pode ser usado pelo provedor para melhorar produtos. */
  dataUseOnFree: boolean;
  keyUrl: string;
  rpm: number;
  concurrency: number;
}

export const PROVIDERS: Record<ProviderId, ProviderDef> = {
  gemini: {
    id: "gemini",
    name: "Google Gemini",
    kind: "free",
    api: "openai",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
    keyEnv: "GEMINI_API_KEY",
    modelEnv: { main: "GEMINI_MODEL", fast: "GEMINI_FAST_MODEL" },
    defaults: { main: "gemini-3.8-flash", fast: "gemini-3.5-flash-lite" },
    dataUseOnFree: true,
    keyUrl: "https://aistudio.google.com/apikey",
    rpm: 10,
    concurrency: 2,
  },
  groq: {
    id: "groq",
    name: "Groq",
    kind: "free",
    api: "openai",
    baseUrl: "https://api.groq.com/openai/v1",
    keyEnv: "GROQ_API_KEY",
    modelEnv: { main: "GROQ_MODEL", fast: "GROQ_FAST_MODEL" },
    defaults: { main: "openai/gpt-oss-120b", fast: "openai/gpt-oss-20b" },
    dataUseOnFree: false,
    keyUrl: "https://console.groq.com/keys",
    rpm: 30,
    concurrency: 3,
  },
  openrouter: {
    id: "openrouter",
    name: "OpenRouter",
    kind: "free",
    api: "openai",
    baseUrl: "https://openrouter.ai/api/v1",
    keyEnv: "OPENROUTER_API_KEY",
    modelEnv: { main: "OPENROUTER_MODEL", fast: "OPENROUTER_MODEL" },
    defaults: { main: "openrouter/free", fast: "openrouter/free" },
    dataUseOnFree: false,
    keyUrl: "https://openrouter.ai/keys",
    rpm: 20,
    concurrency: 2,
  },
  anthropic: {
    id: "anthropic",
    name: "Anthropic (pago)",
    kind: "paid",
    api: "anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    keyEnv: "ANTHROPIC_API_KEY",
    modelEnv: { main: "ANTHROPIC_MODEL", fast: "ANTHROPIC_FAST_MODEL" },
    defaults: { main: "claude-sonnet-5-5", fast: "claude-haiku-5-5" },
    dataUseOnFree: false,
    keyUrl: "https://console.anthropic.com/settings/keys",
    rpm: 50,
    concurrency: 4,
  },
  openai: {
    id: "openai",
    name: "OpenAI (pago)",
    kind: "paid",
    api: "openai",
    baseUrl: "https://api.openai.com/v1",
    keyEnv: "OPENAI_API_KEY",
    modelEnv: { main: "OPENAI_MODEL", fast: "OPENAI_FAST_MODEL" },
    defaults: { main: "gpt-4o-mini", fast: "gpt-4o-mini" },
    dataUseOnFree: false,
    keyUrl: "https://platform.openai.com/api-keys",
    rpm: 50,
    concurrency: 4,
  },
};

export const FREE_PROVIDERS: ProviderId[] = ["gemini", "groq", "openrouter"];
export const PAID_PROVIDERS: ProviderId[] = ["anthropic", "openai"];
export const ALL_PROVIDERS: ProviderId[] = [...FREE_PROVIDERS, ...PAID_PROVIDERS];

export function isProviderId(x: unknown): x is ProviderId {
  return typeof x === "string" && (ALL_PROVIDERS as string[]).includes(x);
}

export interface RouteEntry {
  provider: ProviderId;
  tier: Tier;
}

export interface PaidRoute {
  provider: ProviderId;
  model: string;
}

/** Valida uma lista [provedor, tier] vinda de JSON (arquivo ou tela). */
export function parseRoute(raw: unknown): RouteEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: RouteEntry[] = [];
  for (const item of raw) {
    const [p, t] = Array.isArray(item) ? item : [(item as RouteEntry)?.provider, (item as RouteEntry)?.tier];
    if (isProviderId(p) && PROVIDERS[p].kind === "free" && (t === "main" || t === "fast") && !out.some((e) => e.provider === p && e.tier === t)) {
      out.push({ provider: p, tier: t });
    }
  }
  return out.slice(0, 4);
}

/** Roteamento inicial por função (config/llm-routing.json). */
export const DEFAULT_ROUTING: Record<string, RouteEntry[]> = Object.fromEntries(
  Object.entries(routingFile.routing).map(([slug, chain]) => [slug, parseRoute(chain)]),
);

export const DEFAULT_PAID_ROUTING: Record<string, PaidRoute> = Object.fromEntries(
  Object.entries((routingFile as { paid?: Record<string, PaidRoute> }).paid ?? {}).filter(
    ([, v]) => isProviderId(v?.provider) && PROVIDERS[v.provider].kind === "paid" && typeof v.model === "string" && v.model.length > 0,
  ),
);

export const ROUTE_GROUP_LABEL: Record<string, string> = {
  atlas: "orquestração",
  kai: "código",
  vera: "revisão",
  rex: "segurança (red team)",
  bia: "segurança (blue team)",
  sofia: "planejamento",
  mia: "dados",
  leo: "pesquisa",
  otto: "infra / tarefas repetitivas",
};
