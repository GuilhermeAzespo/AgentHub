// Reserva da cota gratuita por tipo de trabalho (puro, testável). Cada provedor
// gratuito tem um teto diário estimado de chamadas; uma parte (padrão 30%) fica
// guardada para segurança (Rex/Bia) e aprovações (plano e revisão de código):
// o trabalho comum para de usar o provedor antes de chegar nela.
import type { LLMPurpose } from "./types";

export type WorkClass = "security" | "approval" | "general";

export const WORK_CLASS_LABEL: Record<WorkClass, string> = {
  security: "segurança (Rex/Bia)",
  approval: "aprovações (plano e revisão)",
  general: "trabalho comum",
};

export function workClassOf(purpose: LLMPurpose | string): WorkClass {
  if (purpose === "red_team" || purpose === "triage") return "security";
  if (purpose === "plan" || purpose === "code_review" || purpose === "review")
    return "approval";
  return "general";
}

/** Teto diário padrão de chamadas no plano gratuito (estimativa conservadora; ajustável por variável de ambiente). */
export const DEFAULT_DAILY_CALLS: Record<string, number> = {
  gemini: 250,
  groq: 1000,
  openrouter: 50,
};

/**
 * Fuso em que o "dia" da cota vira: Gemini à meia-noite do Pacífico, OpenRouter
 * à meia-noite UTC; Groq usa janela móvel (aproximada pelo dia UTC).
 */
export const QUOTA_DAY_TZ: Record<string, string> = {
  gemini: "America/Los_Angeles",
  openrouter: "UTC",
  groq: "UTC",
};

/** Início do dia de cota do provedor (ms). */
export function quotaDayStart(provider: string, now = Date.now()): number {
  const tz = QUOTA_DAY_TZ[provider] ?? "UTC";
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(now));
  const get = (t: string) =>
    Number(parts.find((p) => p.type === t)?.value ?? 0);
  return (
    now -
    (get("hour") * 3600 + get("minute") * 60 + get("second")) * 1000 -
    (now % 1000)
  );
}

export interface BudgetCheck {
  allowed: boolean;
  /** chamadas já feitas no dia de cota */
  used: number;
  limit: number;
  /** até onde o trabalho comum pode ir */
  generalCap: number;
  reason: string | null;
}

/** Contador de chamadas do dia por provedor e tipo de trabalho (um por processo). */
export class QuotaLedger {
  private days = new Map<
    string,
    { day: number; byClass: Record<WorkClass, number> }
  >();

  private bucket(provider: string, now: number) {
    const day = quotaDayStart(provider, now);
    let b = this.days.get(provider);
    if (!b || b.day !== day) {
      b = { day, byClass: { security: 0, approval: 0, general: 0 } };
      this.days.set(provider, b);
    }
    return b;
  }

  add(provider: string, cls: WorkClass, n = 1, now = Date.now()) {
    this.bucket(provider, now).byClass[cls] += n;
  }

  /** Reidrata a partir do banco (contagens do dia de cota atual). */
  seed(
    provider: string,
    byClass: Partial<Record<WorkClass, number>>,
    now = Date.now(),
  ) {
    const b = this.bucket(provider, now);
    for (const k of Object.keys(byClass) as WorkClass[])
      b.byClass[k] = Math.max(b.byClass[k], byClass[k] ?? 0);
  }

  usage(
    provider: string,
    now = Date.now(),
  ): Record<WorkClass, number> & { total: number } {
    const b = this.bucket(provider, now).byClass;
    return { ...b, total: b.security + b.approval + b.general };
  }

  check(
    provider: string,
    cls: WorkClass,
    limit: number,
    reservePct: number,
    now = Date.now(),
  ): BudgetCheck {
    const used = this.usage(provider, now).total;
    if (!(limit > 0))
      return { allowed: true, used, limit: 0, generalCap: 0, reason: null };
    const generalCap = Math.floor(
      limit * (1 - Math.min(90, Math.max(0, reservePct)) / 100),
    );
    if (cls !== "general")
      return { allowed: true, used, limit, generalCap, reason: null };
    if (used < generalCap)
      return { allowed: true, used, limit, generalCap, reason: null };
    return {
      allowed: false,
      used,
      limit,
      generalCap,
      reason: `cota restante do dia reservada para segurança e aprovações (${used} de ${limit} chamadas usadas; trabalho comum vai até ${generalCap})`,
    };
  }
}
