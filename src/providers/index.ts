// Fábrica de provedores: perfil mock | free | paid, a partir do ambiente e
// da tela "Provedores de IA". Sem chave gratuita, continua em simulação.
import { randomUUID } from "node:crypto";
import type { FetchFn } from "./adapters";
import { PROVIDERS, type ProviderId } from "./catalog";
import { sharedRegistry, type ProviderRegistry } from "./control";
import { MockProvider } from "./mock";
import { RouterProvider, nullLogger, type CallLogger } from "./router";
import { currentLlmConfig, resolveProfile, type LlmConfig, type Profile } from "./settings";
import type { LLMProvider, LLMRequest, LLMResponse } from "./types";

export type { LLMProvider, LLMRequest, LLMResponse } from "./types";

export interface ProviderDeps {
  logger?: CallLogger;
  registry?: ProviderRegistry;
  fetchFn?: FetchFn;
  config?: LlmConfig;
  paidSpentUsd?: (missionId: string) => Promise<number>;
}

/** Simulação com registro das chamadas (o painel de Performance funciona no mock). */
export class LoggedMockProvider implements LLMProvider {
  readonly id = "mock";
  readonly isMock = true;
  readonly defaultModel: string;
  constructor(
    private readonly inner: MockProvider,
    private readonly logger: CallLogger,
  ) {
    this.defaultModel = inner.defaultModel;
  }
  async complete(req: LLMRequest): Promise<LLMResponse> {
    const t0 = Date.now();
    const res = await this.inner.complete(req);
    this.logger.log({
      callId: randomUUID(),
      missionId: req.missionId ?? null,
      taskId: req.taskId ?? null,
      agentSlug: req.agentSlug ?? null,
      purpose: req.purpose,
      profile: "mock",
      provider: "mock",
      model: res.model,
      status: "SUCCESS",
      isFallback: false,
      retryIndex: 0,
      repair: false,
      cached: false,
      latencyMs: Date.now() - t0,
      waitMs: 0,
      inputTokens: res.inputTokens,
      outputTokens: res.outputTokens,
      costUsd: res.costUsd,
      contextTrimmed: 0,
      benchmarkId: req.benchmarkId ?? null,
    });
    return { ...res, meta: { profile: "mock", provider: "mock", model: res.model, attempts: 1, retries: 0, fallbacks: 0, quotaWaitMs: 0, contextTrimmed: 0, cached: false } };
  }
}

export function createProvider(env: NodeJS.ProcessEnv = process.env, deps: ProviderDeps = {}): LLMProvider {
  const cfg = deps.config ?? currentLlmConfig(env);
  const r = resolveProfile(cfg);
  if (r.profile === "mock") {
    const mock = new MockProvider({ latencyMs: Number(env.MOCK_LATENCY_MS ?? 0) || 0 });
    return deps.logger ? new LoggedMockProvider(mock, deps.logger) : mock;
  }
  return new RouterProvider({
    config: cfg,
    profile: r.profile,
    registry: deps.registry ?? sharedRegistry(),
    logger: deps.logger ?? nullLogger,
    fetchFn: deps.fetchFn,
    paidSpentUsd: deps.paidSpentUsd,
  });
}

export interface ProviderStatus {
  profile: Profile;
  isMock: boolean;
  /** selo curto: "SIMULAÇÃO", "GRATUITO · Gemini/Groq", "PAGO · Anthropic" */
  label: string;
  /** provedores gratuitos com chave */
  providers: ProviderId[];
  note: string | null;
  error: string | null;
}

export function providerStatus(env: NodeJS.ProcessEnv = process.env): ProviderStatus {
  try {
    const cfg = currentLlmConfig(env);
    const r = resolveProfile(cfg);
    const short = (id: ProviderId) => PROVIDERS[id].name.replace(/^Google /, "").replace(/ \(pago\)$/, "");
    if (r.profile === "mock") return { profile: "mock", isMock: true, label: "SIMULAÇÃO", providers: [], note: r.note, error: null };
    if (r.profile === "paid") {
      const paid = [...new Set(Object.values(cfg.paidRouting).map((p) => short(p.provider)))];
      return { profile: "paid", isMock: false, label: `PAGO · ${paid.join("/")} + gratuitos`, providers: r.freeReady, note: r.note, error: null };
    }
    return { profile: "free", isMock: false, label: `GRATUITO · ${r.freeReady.map(short).join("/")}`, providers: r.freeReady, note: r.note, error: null };
  } catch (e) {
    return { profile: "mock", isMock: true, label: "SIMULAÇÃO", providers: [], note: null, error: (e as Error).message };
  }
}
