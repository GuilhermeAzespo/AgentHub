// Fábrica de provedores a partir das variáveis de ambiente.
import { MockProvider } from "./mock";
import { AnthropicProvider, LocalProvider, OpenAIProvider } from "./stubs";
import type { LLMProvider } from "./types";
import { ProviderConfigError } from "./types";

export type { LLMProvider, LLMRequest, LLMResponse } from "./types";

export function providerIdFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  return (env.LLM_PROVIDER || "mock").trim().toLowerCase();
}

export function createProvider(env: NodeJS.ProcessEnv = process.env): LLMProvider {
  const id = providerIdFromEnv(env);
  switch (id) {
    case "mock":
      return new MockProvider({ latencyMs: Number(env.MOCK_LATENCY_MS ?? 0) || 0 });
    case "anthropic":
      if (!env.ANTHROPIC_API_KEY) throw new ProviderConfigError("LLM_PROVIDER=anthropic exige ANTHROPIC_API_KEY.");
      return new AnthropicProvider(env.ANTHROPIC_API_KEY, env.ANTHROPIC_MODEL);
    case "openai":
      if (!env.OPENAI_API_KEY) throw new ProviderConfigError("LLM_PROVIDER=openai exige OPENAI_API_KEY.");
      return new OpenAIProvider(env.OPENAI_API_KEY, env.OPENAI_MODEL);
    case "local":
      return new LocalProvider(env.LOCAL_LLM_BASE_URL || "http://localhost:11434/v1", env.LOCAL_LLM_MODEL);
    default:
      throw new ProviderConfigError(`LLM_PROVIDER desconhecido: "${id}". Use mock, anthropic, openai ou local.`);
  }
}
