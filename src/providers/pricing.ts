// Tabela de preços por 1M de tokens (USD) usada para estimar custo.
// Atualize com os preços oficiais do seu provedor antes de usar em produção.
// O preço do "mock-1" é FICTÍCIO: existe só para exercitar o controle de orçamento.

export interface ModelPrice {
  inputPerMTok: number;
  outputPerMTok: number;
}

const PRICES: Record<string, ModelPrice> = {
  "mock-1": { inputPerMTok: 3, outputPerMTok: 15 },
};

const FALLBACK: ModelPrice = { inputPerMTok: 3, outputPerMTok: 15 };

export function estimateCostUsd(model: string, inputTokens: number, outputTokens: number): number {
  const p = PRICES[model] ?? FALLBACK;
  return (inputTokens * p.inputPerMTok + outputTokens * p.outputPerMTok) / 1_000_000;
}

/** Aproximação grosseira (~4 caracteres por token) usada pelo mock. */
export function approxTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}
