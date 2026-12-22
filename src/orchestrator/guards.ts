// Proteções contra loop infinito e custo descontrolado.
import type { MissionRecord } from "@/domain/types";

export type GuardViolation =
  | { kind: "ITERATION_LIMIT"; message: string }
  | { kind: "BUDGET"; message: string };

export function checkMissionGuards(m: MissionRecord): GuardViolation | null {
  if (m.iterations >= m.maxIterations) {
    return {
      kind: "ITERATION_LIMIT",
      message: `Limite de ${m.maxIterations} iterações atingido (${m.iterations}).`,
    };
  }
  if (m.totalCostUsd >= m.costLimitUsd) {
    return {
      kind: "BUDGET",
      message: `Custo acumulado US$ ${m.totalCostUsd.toFixed(4)} atingiu o limite de US$ ${m.costLimitUsd.toFixed(2)}.`,
    };
  }
  if (m.totalTokens >= m.tokenLimit) {
    return {
      kind: "BUDGET",
      message: `Tokens acumulados (${m.totalTokens}) atingiram o limite de ${m.tokenLimit}.`,
    };
  }
  return null;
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
