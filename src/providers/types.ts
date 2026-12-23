import { causeOfKind, type ErrorCause } from "./diagnosis";
// Contrato comum para qualquer provedor de IA (mock, gratuitos, pagos).

/** Para que serve a chamada — ajuda o orquestrador a montar prompts e o mock a responder. */
export type LLMPurpose = "plan" | "execute" | "review" | "consolidate" | "code_review" | "red_team" | "triage" | "health" | "benchmark";

export interface LLMRequest {
  purpose: LLMPurpose;
  model?: string;
  system: string;
  prompt: string;
  maxTokens?: number;
  /**
   * Dados estruturados da chamada (tarefa, tentativa, agente...). Provedores
   * reais ignoram; o MockProvider usa para responder de forma determinística.
   */
  hints?: Record<string, unknown>;
  signal?: AbortSignal;
  /** Quem chama (roteamento por agente e medição de performance). */
  agentSlug?: string;
  missionId?: string | null;
  taskId?: string | null;
  /** Missão sensível: não vai para provedor gratuito que usa o conteúdo. */
  sensitive?: boolean;
  /** O usuário liberou provedor com uso de dados nesta missão sensível. */
  allowDataUse?: boolean;
  /**
   * Validação da saída estruturada: lança se inválida. O roteador faz uma
   * tentativa de reparo no mesmo provedor e depois tenta o próximo.
   */
  validate?: (text: string) => void;
  /** Força um provedor/modelo (teste de conexão e benchmark). */
  only?: { provider: string; model: string };
  /** Agrupa as chamadas de um benchmark. */
  benchmarkId?: string;
}

/** Métricas da chamada lógica (todas as tentativas). */
export interface CallMeta {
  profile: string;
  provider: string;
  model: string;
  /** requisições feitas aos provedores (inclui retries, reparo e fallback) */
  attempts: number;
  retries: number;
  fallbacks: number;
  quotaWaitMs: number;
  contextTrimmed: number;
  cached: boolean;
  errorKind?: string | null;
}

export interface LLMResponse {
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  meta?: CallMeta;
}

export interface LLMProvider {
  /** Identificador: "mock", "free", "paid". */
  readonly id: string;
  /** true = respostas simuladas. A interface exibe isso claramente. */
  readonly isMock: boolean;
  readonly defaultModel: string;
  complete(req: LLMRequest): Promise<LLMResponse>;
  /** Decisão do usuário sobre um bloqueio de provedor (libera o provedor para nova tentativa). */
  release?(provider: string | null): void;
}

export class ProviderNotImplementedError extends Error {
  constructor(provider: string) {
    super(`O provedor "${provider}" ainda não está implementado nesta versão do AgentHub.`);
    this.name = "ProviderNotImplementedError";
  }
}

export class ProviderConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderConfigError";
  }
}

export type ProviderErrorKind = "quota" | "unavailable" | "timeout" | "auth" | "model_not_found" | "bad_request" | "invalid";

/** Erro de uma requisição a um provedor (classificado para retry/fallback). */
export class ProviderCallError extends Error {
  constructor(
    readonly kind: ProviderErrorKind,
    message: string,
    readonly status: number | null = null,
    /** espera pedida pelo provedor (Retry-After / retryDelay), em ms */
    readonly retryAfterMs: number | null = null,
    /** diagnóstico fino (cota diária x minuto, rede x 5xx, configuração...) */
    readonly cause: ErrorCause = causeOfKind(kind),
    /** "provider" quando a espera veio do provedor; null quando não informou */
    readonly retrySource: "provider" | null = retryAfterMs !== null ? "provider" : null,
  ) {
    super(message);
    this.name = "ProviderCallError";
  }
}

/** Todos os provedores gratuitos falharam ou estão sem cota: a missão pausa. */
export class QuotaExhaustedError extends Error {
  constructor(
    message: string,
    /** quando a cota deve voltar (se algum provedor informou) */
    readonly retryAt: Date | null,
    readonly meta: CallMeta | null = null,
  ) {
    super(message);
    this.name = "QuotaExhaustedError";
  }
}

export type DecisionReason = "sensitive" | "auth" | "config" | "paid";

/** Precisa de decisão do usuário (nada é enviado em silêncio). */
export class ProviderDecisionError extends Error {
  constructor(
    readonly reason: DecisionReason,
    message: string,
    readonly provider: string | null = null,
    readonly meta: CallMeta | null = null,
  ) {
    super(message);
    this.name = "ProviderDecisionError";
  }
}
