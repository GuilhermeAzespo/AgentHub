// Diagnóstico de erro de provedor (puro, testável). O `kind` (ProviderErrorKind)
// continua decidindo retry/fallback; a `cause` diz o que aconteceu de verdade,
// para a tela Provedores de IA ser acionável. Nada aqui vê ou devolve chave.
import type { ProviderErrorKind } from "./types";

export type ErrorCause =
  | "quota_daily" // cota diária (ou do período) esgotada
  | "rate_limit" // limite por minuto/temporário
  | "credits_required" // provedor pede crédito/saldo (nunca vira gasto: só avisa)
  | "auth_invalid" // chave recusada
  | "forbidden" // acesso negado (conta, região, permissão do modelo)
  | "model_unavailable" // modelo inexistente, desativado ou sem endpoint
  | "request_too_large" // pedido maior que o limite do modelo/conta
  | "bad_request"
  | "network_dns"
  | "network_tls"
  | "network"
  | "timeout"
  | "overloaded" // 503/529: provedor sobrecarregado
  | "server_error" // outro 5xx
  | "invalid_response"; // vazia, não-JSON ou fora do formato

export const CAUSE_LABEL: Record<ErrorCause, string> = {
  quota_daily: "Cota diária esgotada",
  rate_limit: "Limite por minuto (temporário)",
  credits_required: "Provedor pede crédito/saldo",
  auth_invalid: "Chave inválida ou recusada",
  forbidden: "Acesso negado pela conta",
  model_unavailable: "Modelo indisponível na conta",
  request_too_large: "Pedido grande demais para o modelo",
  bad_request: "Pedido recusado",
  network_dns: "Falha de DNS até o provedor",
  network_tls: "Falha de TLS até o provedor",
  network: "Falha de rede até o provedor",
  timeout: "Tempo esgotado",
  overloaded: "Provedor sobrecarregado",
  server_error: "Erro interno do provedor (5xx)",
  invalid_response: "Resposta inválida",
};

/** O que fazer (aparece ao lado do erro). Configuração nunca é tratada como falta de cota. */
export const CAUSE_ACTION: Record<ErrorCause, string> = {
  quota_daily:
    "Aguarde o reset da cota; segurança e aprovações têm prioridade quando ela voltar.",
  rate_limit: "Volta sozinho em instantes; o AgentHub espera e tenta de novo.",
  credits_required:
    "O provedor está pedindo saldo. Nada pago é usado sem a sua aprovação; troque o modelo por um gratuito ou aguarde.",
  auth_invalid: "Configuração: confira ou troque a chave em Provedores de IA.",
  forbidden:
    "Configuração: a conta não tem acesso a este modelo (ou à região). Troque o modelo ou revise a conta.",
  model_unavailable:
    "Configuração: o modelo não existe mais ou não está na conta. Escolha outro modelo.",
  request_too_large:
    "Reduza o contexto ou use um modelo com limite maior; repetir não resolve.",
  bad_request: "Veja a mensagem do provedor; repetir igual não resolve.",
  network_dns:
    "O servidor não resolveu o endereço do provedor: confira DNS/saída de rede do container.",
  network_tls:
    "Falha no certificado/TLS até o provedor: confira proxy ou inspeção de TLS na rede.",
  network:
    "Conexão recusada ou interrompida: confira a saída de rede do servidor.",
  timeout: "O provedor demorou demais; o AgentHub tenta de novo com espera.",
  overloaded:
    "Provedor sobrecarregado; volta sozinho, o AgentHub tenta de novo.",
  server_error:
    "Erro do lado do provedor; o AgentHub tenta de novo com espera.",
  invalid_response:
    "O modelo respondeu fora do formato; o AgentHub repara uma vez e passa ao próximo.",
};

/** Erro de configuração: não se resolve esperando. */
export const CONFIG_CAUSES: ErrorCause[] = [
  "auth_invalid",
  "forbidden",
  "model_unavailable",
];

export interface Diagnosis {
  kind: ProviderErrorKind;
  cause: ErrorCause;
  /** espera em ms até poder tentar de novo, se conhecida */
  retryAfterMs: number | null;
  /** "provider": o provedor informou (Retry-After, reset); null: não informou */
  retrySource: "provider" | null;
}

/** "2m59.56s", "1h2m", "7.66s", "120ms", "30s" → ms. */
export function parseDuration(s: string | null | undefined): number | null {
  if (!s) return null;
  const v = s.trim();
  if (/^\d+(\.\d+)?$/.test(v)) return Math.round(Number(v) * 1000);
  const re = /(\d+(?:\.\d+)?)(ms|h|m|s)/g;
  let total = 0;
  let any = false;
  for (const m of v.matchAll(re)) {
    any = true;
    const n = Number(m[1]);
    total +=
      m[2] === "ms"
        ? n
        : m[2] === "h"
          ? n * 3_600_000
          : m[2] === "m"
            ? n * 60_000
            : n * 1000;
  }
  return any && v.replace(re, "") === "" ? Math.round(total) : null;
}

type HeaderGet = { get(name: string): string | null };

/**
 * Quando dá para tentar de novo, pelo que o provedor informou:
 * Retry-After (segundos ou data), X-RateLimit-Reset (epoch, OpenRouter),
 * x-ratelimit-reset-requests/-tokens (duração, Groq) e retryDelay no corpo (Gemini).
 */
export function resetFromResponse(
  headers: HeaderGet,
  body: string,
  now = Date.now(),
): number | null {
  const ra = headers.get("retry-after");
  if (ra) {
    const secs = Number(ra);
    if (Number.isFinite(secs) && secs >= 0) return Math.round(secs * 1000);
    const at = Date.parse(ra);
    if (Number.isFinite(at)) return Math.max(0, at - now);
  }
  const reset = headers.get("x-ratelimit-reset");
  if (reset && /^\d+$/.test(reset.trim())) {
    const n = Number(reset);
    const at = n > 1e12 ? n : n > 1e9 ? n * 1000 : now + n * 1000;
    return Math.max(0, at - now);
  }
  // Groq: o limite esgotado é o que está com "remaining" = 0.
  const parts: number[] = [];
  for (const k of ["requests", "tokens"]) {
    const remaining = headers.get(`x-ratelimit-remaining-${k}`);
    const d = parseDuration(headers.get(`x-ratelimit-reset-${k}`));
    if (d !== null && (remaining === null || Number(remaining) <= 0))
      parts.push(d);
  }
  if (parts.length) return Math.max(...parts);
  const m =
    /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(body) ??
    /try again in ((?:\d+(?:\.\d+)?(?:ms|h|m|s))+)/i.exec(body);
  if (m)
    return m[0].includes("retryDelay")
      ? Math.round(Number(m[1]) * 1000)
      : parseDuration(m[1]);
  return null;
}

const DAILY =
  /per.?day|daily|PerDay|\bRPD\b|\bTPD\b|free-models-per-day|requests per day|tokens per day|quota exceeded for metric.*day|limit: \d+.*per day/i;
const QUOTA = /quota|rate.?limit|resource.?exhausted|too many requests/i;
const MODEL =
  /model[^\n]{0,80}?(decommissioned|deprecated|not found|does not exist|not supported|is not available|no longer)|no endpoints found|unknown model|invalid model/i;

/** Resposta HTTP de erro → diagnóstico. */
export function diagnoseHttp(
  status: number,
  headers: HeaderGet,
  body: string,
  now = Date.now(),
): Diagnosis {
  const wait = resetFromResponse(headers, body, now);
  const src = wait !== null ? ("provider" as const) : null;
  if (status === 429)
    return {
      kind: "quota",
      cause: DAILY.test(body) ? "quota_daily" : "rate_limit",
      retryAfterMs: wait,
      retrySource: src,
    };
  if (status === 402)
    return {
      kind: "quota",
      cause: "credits_required",
      retryAfterMs: wait,
      retrySource: src,
    };
  if (status === 401)
    return {
      kind: "auth",
      cause: "auth_invalid",
      retryAfterMs: null,
      retrySource: null,
    };
  if (status === 403) {
    if (
      QUOTA.test(body) &&
      !/api.?key|unauthori[sz]ed|invalid.*key/i.test(body)
    )
      return {
        kind: "quota",
        cause: DAILY.test(body) ? "quota_daily" : "rate_limit",
        retryAfterMs: wait,
        retrySource: src,
      };
    return {
      kind: "auth",
      cause: /api.?key|invalid.*key|unauthori[sz]ed/i.test(body)
        ? "auth_invalid"
        : "forbidden",
      retryAfterMs: null,
      retrySource: null,
    };
  }
  if (status === 404 || MODEL.test(body))
    return {
      kind: "model_not_found",
      cause: "model_unavailable",
      retryAfterMs: null,
      retrySource: null,
    };
  if (status === 408 || status === 504)
    return {
      kind: "timeout",
      cause: "timeout",
      retryAfterMs: wait,
      retrySource: src,
    };
  if (status === 503 || status === 529)
    return {
      kind: "unavailable",
      cause: "overloaded",
      retryAfterMs: wait,
      retrySource: src,
    };
  if (status >= 500)
    return {
      kind: "unavailable",
      cause: "server_error",
      retryAfterMs: wait,
      retrySource: src,
    };
  if (status === 413)
    return {
      kind: "bad_request",
      cause: "request_too_large",
      retryAfterMs: null,
      retrySource: null,
    };
  // Alguns provedores devolvem 400 para cota diária.
  if (QUOTA.test(body))
    return {
      kind: "quota",
      cause: DAILY.test(body) ? "quota_daily" : "rate_limit",
      retryAfterMs: wait,
      retrySource: src,
    };
  if (
    /context.{0,20}(length|window)|too many tokens|maximum.{0,20}tokens|request too large/i.test(
      body,
    )
  )
    return {
      kind: "bad_request",
      cause: "request_too_large",
      retryAfterMs: null,
      retrySource: null,
    };
  return {
    kind: "bad_request",
    cause: "bad_request",
    retryAfterMs: null,
    retrySource: null,
  };
}

/** Exceção de rede (fetch) → diagnóstico, pelo código do erro de baixo nível. */
export function diagnoseNetwork(
  e: unknown,
): Diagnosis & { code: string | null } {
  const err = e as {
    name?: string;
    message?: string;
    code?: string;
    cause?: { code?: string; message?: string; name?: string };
  };
  if (
    err?.name === "AbortError" ||
    err?.name === "TimeoutError" ||
    err?.cause?.name === "TimeoutError"
  )
    return {
      kind: "timeout",
      cause: "timeout",
      retryAfterMs: null,
      retrySource: null,
      code: null,
    };
  const code = String(err?.cause?.code ?? err?.code ?? "") || null;
  const text = `${code ?? ""} ${err?.cause?.message ?? ""} ${err?.message ?? ""}`;
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(text))
    return {
      kind: "unavailable",
      cause: "network_dns",
      retryAfterMs: null,
      retrySource: null,
      code,
    };
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|TLS|SSL|ALTNAME/i.test(text))
    return {
      kind: "unavailable",
      cause: "network_tls",
      retryAfterMs: null,
      retrySource: null,
      code,
    };
  if (
    /UND_ERR_CONNECT_TIMEOUT|ETIMEDOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT/i.test(
      text,
    )
  )
    return {
      kind: "timeout",
      cause: "timeout",
      retryAfterMs: null,
      retrySource: null,
      code,
    };
  return {
    kind: "unavailable",
    cause: "network",
    retryAfterMs: null,
    retrySource: null,
    code,
  };
}

/** Causa padrão quando só se conhece o `kind` (erros antigos/sem diagnóstico). */
export function causeOfKind(kind: ProviderErrorKind): ErrorCause {
  return (
    {
      quota: "rate_limit",
      unavailable: "server_error",
      timeout: "timeout",
      auth: "auth_invalid",
      model_not_found: "model_unavailable",
      bad_request: "bad_request",
      invalid: "invalid_response",
    } as const
  )[kind];
}

/** Próxima meia-noite num fuso (para estimar o reset da cota diária). */
function nextMidnight(tz: string, now: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(now));
  const get = (t: string) =>
    Number(parts.find((p) => p.type === t)?.value ?? 0);
  const sinceMidnight =
    (get("hour") * 3600 + get("minute") * 60 + get("second")) * 1000;
  return now - sinceMidnight + 86_400_000;
}

/**
 * Estimativa de retorno quando o provedor NÃO informou (sempre marcada como estimativa).
 * Cota diária: Gemini reinicia à meia-noite do Pacífico; OpenRouter à meia-noite UTC;
 * Groq usa janela móvel (estimativa de 1 h). Minuto/sobrecarga: 1 min.
 */
export function estimateRetry(
  provider: string,
  cause: ErrorCause,
  now = Date.now(),
): number | null {
  if (
    CONFIG_CAUSES.includes(cause) ||
    cause === "request_too_large" ||
    cause === "bad_request"
  )
    return null;
  if (cause === "quota_daily" || cause === "credits_required") {
    if (provider === "gemini") return nextMidnight("America/Los_Angeles", now);
    if (provider === "openrouter") return nextMidnight("UTC", now);
    return now + 3_600_000;
  }
  if (cause === "rate_limit" || cause === "overloaded") return now + 60_000;
  return now + 2 * 60_000;
}

/** Breaker para cota diária sem informação: sonda de novo a cada 15 min (a estimativa pode estar errada). */
export const DAILY_PROBE_MS = 15 * 60_000;
