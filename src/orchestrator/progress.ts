// Progresso, loop e limites: o que é uma iteração, como detectar que a missão
// parou de avançar e quanto exatamente cada aprovação de limite libera.
//
// ITERAÇÃO = uma "onda": o grupo de tarefas prontas que roda em paralelo. Cada
// tarefa da onda custa, em geral, 2 chamadas ao modelo (execução + revisão da
// Vera). A revisão de código final e o portão de segurança somam chamadas sem
// somar iterações. Por isso o limite de iterações sempre anda junto com um teto
// de chamadas: aprovar mais iterações nunca libera chamadas sem limite.
import { createHash } from "node:crypto";
import type { MissionRecord } from "@/domain/types";
import type { UsageLimit } from "./guards";

export const ITERATION_MEANING =
  "Uma iteração é uma onda de trabalho: as tarefas prontas rodam em paralelo e cada uma custa, em geral, 2 chamadas (execução + revisão da Vera).";

/** Ondas seguidas sem nenhuma tarefa concluída antes de pausar por falta de progresso. */
export function noProgressWaves(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.MISSION_NO_PROGRESS_WAVES);
  return Number.isFinite(n) && n >= 2 ? Math.floor(n) : 3;
}

/** Repetições do mesmo sinal (mesma saída, mesma devolução, mesmo erro) numa tarefa. */
export const STALL_REPEATS = 2;

/** Assinatura estável de um texto (espaços, caixa e números de tentativa não contam). */
export function signature(text: string | null | undefined): string {
  const norm = (text ?? "")
    .toLowerCase()
    .replace(/tentativa\s*\d+\s*\/\s*\d+/g, "")
    .replace(/rodada\s*\d+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 20_000);
  return createHash("sha256").update(norm).digest("hex").slice(0, 16);
}

/** Sinal de "andou em círculo": a nova saída/nota/erro é igual à anterior. */
export function isRepeat(previous: string | null | undefined, next: string | null | undefined): boolean {
  if (!previous || !next) return false;
  return signature(previous) === signature(next);
}

// ------------------------------------------------------------------ opções de limite

export type LimitKind = "ITERATION_LIMIT" | "USAGE" | "BUDGET" | "NO_PROGRESS" | "BLOCKED";

export interface LimitOption {
  key: "small" | "large";
  /** exatamente o que é liberado, em linguagem simples */
  label: string;
  /** campos da missão gravados ao aprovar (sempre valores fechados) */
  patch: Partial<Pick<MissionRecord, "maxIterations" | "maxCalls" | "maxCallsPerAgent" | "maxInputTokens" | "maxOutputTokens" | "maxMinutes" | "costLimitUsd" | "tokenLimit">>;
  /** só BLOCKED / NO_PROGRESS: tentativas extras por tarefa travada */
  retries?: number;
}

const k = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)} mil` : String(n));

/**
 * Opções pequena e grande para a aprovação. Sem folga, o teto de chamadas vira
 * "chamadas atuais + N": aprovar libera no máximo N chamadas, nunca infinito.
 */
export function limitOptions(
  kind: LimitKind,
  m: MissionRecord,
  extra: { limit?: UsageLimit; agentName?: string; stuckTasks?: number } = {},
): LimitOption[] {
  // Libera N chamadas a partir de agora; se o teto atual já tem essa folga, ele
  // fica como está (nunca reduz o que você configurou) e o texto diz isso.
  const room = m.maxCalls - m.calls;
  const calls = (n: number) =>
    room >= n
      ? { patch: { maxCallsPerAgent: m.maxCallsPerAgent + n }, text: `teto de chamadas mantido em ${m.maxCalls} (restam ${room})` }
      : { patch: { maxCalls: m.calls + n, maxCallsPerAgent: m.maxCallsPerAgent + n }, text: `até +${n} chamadas` };
  const it = (n: number) => Math.max(m.maxIterations, m.iterations + n);
  switch (kind) {
    case "ITERATION_LIMIT": {
      const [s, l] = [calls(10), calls(20)];
      return [
        { key: "small", label: `+5 iterações e ${s.text}`, patch: { maxIterations: m.iterations + 5, ...s.patch } },
        { key: "large", label: `+10 iterações e ${l.text}`, patch: { maxIterations: m.iterations + 10, ...l.patch } },
      ];
    }
    case "NO_PROGRESS": {
      const [s, l] = [calls(6), calls(12)];
      return [
        { key: "small", label: `Mais 1 tentativa com a sua orientação: +2 iterações e ${s.text}`, patch: { maxIterations: it(2), ...s.patch }, retries: 1 },
        { key: "large", label: `Mais 2 tentativas: +4 iterações e ${l.text}`, patch: { maxIterations: it(4), ...l.patch }, retries: 2 },
      ];
    }
    case "BLOCKED": {
      const n = Math.max(1, extra.stuckTasks ?? 1);
      const [s, l] = [calls(2 * n), calls(4 * n)];
      return [
        { key: "small", label: `Mais 1 tentativa para ${n} tarefa(s) com falha: ${s.text}`, patch: { maxIterations: it(2), ...s.patch }, retries: 1 },
        { key: "large", label: `Mais 2 tentativas para ${n} tarefa(s) com falha: ${l.text}`, patch: { maxIterations: it(3), ...l.patch }, retries: 2 },
      ];
    }
    case "USAGE":
      switch (extra.limit) {
        case "agentCalls": {
          const who = extra.agentName ? ` (${extra.agentName})` : "";
          const [s, l] = [calls(5), calls(10)];
          return [
            { key: "small", label: `+5 chamadas por agente${who}; ${s.text}`, patch: { ...s.patch, maxCallsPerAgent: m.maxCallsPerAgent + 5 } },
            { key: "large", label: `+10 chamadas por agente${who}; ${l.text}`, patch: { ...l.patch, maxCallsPerAgent: m.maxCallsPerAgent + 10 } },
          ];
        }        case "inputTokens":
          return [
            { key: "small", label: `+${k(60_000)} tokens de entrada`, patch: { maxInputTokens: m.inputTokens + 60_000 } },
            { key: "large", label: `+${k(120_000)} tokens de entrada`, patch: { maxInputTokens: m.inputTokens + 120_000 } },
          ];
        case "outputTokens":
          return [
            { key: "small", label: `+${k(15_000)} tokens de saída`, patch: { maxOutputTokens: m.outputTokens + 15_000 } },
            { key: "large", label: `+${k(30_000)} tokens de saída`, patch: { maxOutputTokens: m.outputTokens + 30_000 } },
          ];
        case "minutes": {
          const used = Math.ceil(m.modelMs / 60_000);
          return [
            { key: "small", label: "+5 min de tempo de modelo", patch: { maxMinutes: used + 5 } },
            { key: "large", label: "+10 min de tempo de modelo", patch: { maxMinutes: used + 10 } },
          ];
        }
        default:
          return [
            { key: "small", label: "Até +10 chamadas", patch: { ...calls(10).patch, maxCalls: Math.max(m.maxCalls, m.calls + 10) } },
            { key: "large", label: "Até +20 chamadas", patch: { ...calls(20).patch, maxCalls: Math.max(m.maxCalls, m.calls + 20) } },
          ];
      }
    case "BUDGET": {
      const usd = (n: number) => `US$ ${n.toFixed(2).replace(".", ",")}`;
      if (m.totalCostUsd >= m.costLimitUsd) {
        return [
          { key: "small", label: `+${usd(0.5)} no limite de custo`, patch: { costLimitUsd: Math.round((m.totalCostUsd + 0.5) * 100) / 100 } },
          { key: "large", label: `+${usd(1)} no limite de custo`, patch: { costLimitUsd: Math.round((m.totalCostUsd + 1) * 100) / 100 } },
        ];
      }
      return [
        { key: "small", label: `+${k(50_000)} tokens no limite da missão`, patch: { tokenLimit: m.totalTokens + 50_000 } },
        { key: "large", label: `+${k(100_000)} tokens no limite da missão`, patch: { tokenLimit: m.totalTokens + 100_000 } },
      ];
    }
  }
}

/** Escolhe a opção pedida (ou a pequena) e garante que só aumenta o que foi mostrado. */
export function pickOption(options: unknown, key: string | undefined): LimitOption | null {
  if (!Array.isArray(options) || options.length === 0) return null;
  const list = options as LimitOption[];
  return list.find((o) => o.key === key) ?? list.find((o) => o.key === "small") ?? list[0];
}

/** Patch seguro: só números finitos e positivos dos campos conhecidos. */
export function safePatch(p: LimitOption["patch"]): LimitOption["patch"] {
  const out: LimitOption["patch"] = {};
  const keys = ["maxIterations", "maxCalls", "maxCallsPerAgent", "maxInputTokens", "maxOutputTokens", "maxMinutes", "costLimitUsd", "tokenLimit"] as const;
  for (const key of keys) {
    const v = Number(p?.[key]);
    if (Number.isFinite(v) && v > 0) out[key] = v;
  }
  return out;
}
