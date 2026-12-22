// Proteções contra loop infinito, custo descontrolado e consumo de cota.
import type { MissionRecord } from "@/domain/types";

export type UsageLimit = "calls" | "inputTokens" | "outputTokens" | "minutes" | "agentCalls";

export type GuardViolation =
  | { kind: "ITERATION_LIMIT"; message: string }
  | { kind: "BUDGET"; message: string }
  | { kind: "USAGE"; limit: UsageLimit; message: string; agentName?: string };

/** Tetos de uso dos modelos (chamadas, tokens de entrada/saída, tempo). */
export function checkUsageCeilings(m: MissionRecord): GuardViolation | null {
  if (m.calls >= m.maxCalls) return { kind: "USAGE", limit: "calls", message: `Teto de ${m.maxCalls} chamadas aos modelos atingido (${m.calls}).` };
  if (m.inputTokens >= m.maxInputTokens) return { kind: "USAGE", limit: "inputTokens", message: `Teto de ${m.maxInputTokens} tokens de entrada atingido (${m.inputTokens}).` };
  if (m.outputTokens >= m.maxOutputTokens) return { kind: "USAGE", limit: "outputTokens", message: `Teto de ${m.maxOutputTokens} tokens de saída atingido (${m.outputTokens}).` };
  if (m.modelMs >= m.maxMinutes * 60_000) return { kind: "USAGE", limit: "minutes", message: `Teto de ${m.maxMinutes} min de tempo de modelo atingido (${Math.round(m.modelMs / 60_000)} min).` };
  if (m.totalCostUsd >= m.costLimitUsd) {
    return { kind: "BUDGET", message: `Custo acumulado US$ ${m.totalCostUsd.toFixed(4)} atingiu o limite de US$ ${m.costLimitUsd.toFixed(2)}.` };
  }
  if (m.totalTokens >= m.tokenLimit) {
    return { kind: "BUDGET", message: `Tokens acumulados (${m.totalTokens}) atingiram o limite de ${m.tokenLimit}.` };
  }
  return null;
}

export function checkMissionGuards(m: MissionRecord): GuardViolation | null {
  if (m.iterations >= m.maxIterations) {
    return {
      kind: "ITERATION_LIMIT",
      message: `Limite de ${m.maxIterations} iterações atingido (${m.iterations}).`,
    };
  }
  return checkUsageCeilings(m);
}

/**
 * Interrompe a missão de forma limpa (sem gastar tentativas das tarefas):
 * cota gratuita esgotada, decisão necessária sobre provedor ou teto de uso.
 */
export class MissionPauseError extends Error {
  constructor(
    readonly pause:
      | { kind: "quota"; retryAt: Date | null; detail: string }
      | { kind: "decision"; reason: string; provider: string | null; detail: string }
      | { kind: "guard"; violation: GuardViolation },
  ) {
    super(pause.kind === "guard" ? pause.violation.message : pause.detail);
    this.name = "MissionPauseError";
  }
}

export class TimeoutError extends Error {
  constructor(ms: number) {
    super(`Tempo limite de ${ms} ms excedido`);
    this.name = "TimeoutError";
  }
}

/** Executa fn com timeout; aborta o AbortSignal entregue a fn quando estoura. */
export async function withTimeout<T>(ms: number, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new TimeoutError(ms));
    }, ms);
  });
  try {
    return await Promise.race([fn(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
