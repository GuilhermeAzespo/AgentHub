// Visão de diagnóstico de um provedor (pura): a mesma informação na tela
// Provedores de IA e, depois, no MCP. Horários em Brasília; previsão sempre
// marcada como "informada pelo provedor" ou "estimativa".
import {
  CAUSE_ACTION,
  CAUSE_LABEL,
  CONFIG_CAUSES,
  type ErrorCause,
} from "./diagnosis";

export interface HealthRow {
  status: string;
  lastCheckAt: Date | null;
  lastOkAt: Date | null;
  lastError: string | null;
  lastErrorCause: string | null;
  lastErrorAt: Date | null;
  lastHttpStatus: number | null;
  lastModel: string | null;
  retryAt: Date | null;
  retrySource: string | null;
  breakerKind: string | null;
  breakerReason: string | null;
  cooldownUntil: Date | null;
}

export interface UsageRow {
  status: string;
  errorCause: string | null;
  errorKind: string | null;
  count: number;
  inputTokens: number;
  outputTokens: number;
}

export interface ProviderDiagnostic {
  state: "ok" | "quota" | "down" | "misconfigured" | "no_key" | "unknown";
  stateLabel: string;
  /** o erro é de configuração: esperar não resolve */
  isConfig: boolean;
  lastError: {
    cause: string | null;
    label: string;
    action: string | null;
    message: string | null;
    at: string | null;
    httpStatus: number | null;
    model: string | null;
  } | null;
  breaker: {
    open: boolean;
    kind: string | null;
    until: string | null;
    reason: string | null;
    label: string;
  };
  /** próxima tentativa permitida (breaker) e previsão de retorno da cota */
  nextAttemptAt: string | null;
  forecast: {
    at: string;
    source: "provider" | "estimate";
    label: string;
  } | null;
  usage: {
    calls: number;
    ok: number;
    errors: number;
    skipped: number;
    inputTokens: number;
    outputTokens: number;
    byCause: { cause: string; label: string; count: number }[];
  };
}

const SP = (d: Date) =>
  d.toLocaleString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    dateStyle: "short",
    timeStyle: "short",
  });

const STATE_LABEL: Record<ProviderDiagnostic["state"], string> = {
  ok: "saudável",
  quota: "sem cota agora",
  down: "fora do ar / falhando",
  misconfigured: "erro de configuração",
  no_key: "sem chave",
  unknown: "não testado",
};

export function providerDiagnostic(
  h: HealthRow | null,
  usage: UsageRow[],
  hasKey: boolean,
  now = new Date(),
): ProviderDiagnostic {
  const cause = (h?.lastErrorCause ?? null) as ErrorCause | null;
  const isConfig =
    !!cause && CONFIG_CAUSES.includes(cause) && h?.status === "misconfigured";
  const state: ProviderDiagnostic["state"] = !hasKey
    ? "no_key"
    : !h
      ? "unknown"
      : ((["ok", "quota", "down", "misconfigured"].includes(h.status)
          ? h.status
          : "unknown") as ProviderDiagnostic["state"]);
  const open =
    !!h?.cooldownUntil && h.cooldownUntil > now && h.breakerKind !== null;
  const misconfOpen = state === "misconfigured";
  const forecast =
    h?.retryAt &&
    h.retryAt > now &&
    (h.retrySource === "provider" || h.retrySource === "estimate")
      ? {
          at: h.retryAt.toISOString(),
          source: h.retrySource as "provider" | "estimate",
          label:
            h.retrySource === "provider"
              ? `volta em ${SP(h.retryAt)} (informado pelo provedor)`
              : `estimativa: por volta de ${SP(h.retryAt)} (o provedor não informou)`,
        }
      : null;
  const byCause = new Map<string, number>();
  let calls = 0,
    ok = 0,
    errors = 0,
    skipped = 0,
    inputTokens = 0,
    outputTokens = 0;
  for (const u of usage) {
    if (u.status === "SUCCESS") ok += u.count;
    if (u.status === "ERROR") errors += u.count;
    if (u.status === "SKIPPED" || u.status === "BLOCKED") skipped += u.count;
    if (u.status === "SUCCESS" || u.status === "ERROR") calls += u.count;
    inputTokens += u.inputTokens;
    outputTokens += u.outputTokens;
    if (u.status === "ERROR") {
      const c = u.errorCause ?? u.errorKind ?? "desconhecido";
      byCause.set(c, (byCause.get(c) ?? 0) + u.count);
    }
  }
  return {
    state,
    stateLabel: STATE_LABEL[state],
    isConfig,
    lastError:
      h && (h.lastError || cause)
        ? {
            cause,
            label: cause ? (CAUSE_LABEL[cause] ?? cause) : "erro",
            action: cause ? (CAUSE_ACTION[cause] ?? null) : null,
            message: h.lastError,
            at: (h.lastErrorAt ?? h.lastCheckAt)?.toISOString() ?? null,
            httpStatus: h.lastHttpStatus,
            model: h.lastModel,
          }
        : null,
    breaker: {
      open: open || misconfOpen,
      kind: misconfOpen ? "misconfigured" : open ? h!.breakerKind : null,
      until: open ? h!.cooldownUntil!.toISOString() : null,
      reason: open || misconfOpen ? (h?.breakerReason ?? null) : null,
      label: misconfOpen
        ? "aberto até corrigir a configuração (salvar a chave ou testar de novo)"
        : open
          ? `aberto até ${SP(h!.cooldownUntil!)}`
          : "fechado (pode tentar)",
    },
    nextAttemptAt: misconfOpen
      ? null
      : open
        ? h!.cooldownUntil!.toISOString()
        : now.toISOString(),
    forecast: isConfig ? null : forecast,
    usage: {
      calls,
      ok,
      errors,
      skipped,
      inputTokens,
      outputTokens,
      byCause: [...byCause.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([c, count]) => ({
          cause: c,
          label: CAUSE_LABEL[c as ErrorCause] ?? c,
          count,
        })),
    },
  };
}
