// Pontos de integração para provedores reais. NÃO IMPLEMENTADOS nesta versão:
// cada um valida a configuração e lança ProviderNotImplementedError em complete().
// Para conectar, implemente complete() chamando a API do provedor, lendo a
// chave apenas de variável de ambiente (ver README, seção "Provedor real").
import type { LLMProvider, LLMRequest, LLMResponse } from "./types";
import { ProviderNotImplementedError } from "./types";

export class AnthropicProvider implements LLMProvider {
  readonly id = "anthropic";
  readonly isMock = false;
  readonly defaultModel: string;
  constructor(private readonly apiKey: string, model?: string) {
    this.defaultModel = model || "claude-sonnet-5-5";
  }
  async complete(_req: LLMRequest): Promise<LLMResponse> {
    // TODO(fase 2): POST https://api.anthropic.com/v1/messages com x-api-key = this.apiKey
    void this.apiKey;
    throw new ProviderNotImplementedError(this.id);
  }
}

export class OpenAIProvider implements LLMProvider {
  readonly id = "openai";
  readonly isMock = false;
  readonly defaultModel: string;
  constructor(private readonly apiKey: string, model?: string) {
    this.defaultModel = model || "gpt-4o-mini";
  }
  async complete(_req: LLMRequest): Promise<LLMResponse> {
    void this.apiKey;
    throw new ProviderNotImplementedError(this.id);
  }
}

/** Modelo local com API compatível com OpenAI (Ollama, LM Studio, vLLM...). */
export class LocalProvider implements LLMProvider {
  readonly id = "local";
  readonly isMock = false;
  readonly defaultModel: string;
  constructor(private readonly baseUrl: string, model?: string) {
    this.defaultModel = model || "llama3.1";
  }
  async complete(_req: LLMRequest): Promise<LLMResponse> {
    void this.baseUrl;
    throw new ProviderNotImplementedError(this.id);
  }
}
