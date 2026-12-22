// Contrato comum para qualquer provedor de IA (mock, Anthropic, OpenAI, local).

/** Para que serve a chamada — ajuda o orquestrador a montar prompts e o mock a responder. */
export type LLMPurpose = "plan" | "execute" | "review" | "consolidate" | "code_review" | "red_team" | "triage";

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
}

export interface LLMResponse {
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface LLMProvider {
  /** Identificador: "mock", "anthropic", "openai", "local". */
  readonly id: string;
  /** true = respostas simuladas. A interface exibe isso claramente. */
  readonly isMock: boolean;
  readonly defaultModel: string;
  complete(req: LLMRequest): Promise<LLMResponse>;
}

export class ProviderNotImplementedError extends Error {
  constructor(provider: string) {
    super(
      `O provedor "${provider}" ainda não está implementado nesta versão do AgentHub. ` +
        `Use LLM_PROVIDER=mock ou implemente o método complete() em src/providers/${provider}.ts (ver README).`,
    );
    this.name = "ProviderNotImplementedError";
  }
}

export class ProviderConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderConfigError";
  }
}
