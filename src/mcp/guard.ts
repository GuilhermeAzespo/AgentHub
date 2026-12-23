// Proteções do endpoint /mcp (puro, testável): HTTPS, Host/Origin (DNS
// rebinding), CORS restrito, cabeçalhos de segurança, limite por chave e
// resumo de parâmetros sem segredos para a auditoria.
import { maskSecrets } from "@/security/types";

type Env = Record<string, string | undefined>;

export interface McpConfig {
  allowedHosts: string[];
  allowedOrigins: string[];
  allowHttp: boolean;
  ratePerMin: number;
  maxBodyBytes: number;
  toolTimeoutMs: number;
  pageMax: number;
}

const list = (v: string | undefined) =>
  (v ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

const num = (v: string | undefined, def: number, min: number, max: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= min ? Math.min(max, Math.floor(n)) : def;
};

function hostOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return null;
  }
}

function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin.toLowerCase();
  } catch {
    return null;
  }
}

export function mcpConfig(env: Env = process.env): McpConfig {
  // Leitura dinâmica (não inlinada no build): a URL pública vem do ambiente em execução.
  const appUrl = env["APP_URL"] || env["NEXT_PUBLIC_APP_URL"];
  const appHost = hostOf(appUrl);
  const appOrigin = originOf(appUrl);
  return {
    allowedHosts: [
      ...new Set([
        ...(appHost ? [appHost] : []),
        ...list(env.MCP_ALLOWED_HOSTS),
      ]),
    ],
    allowedOrigins: [
      ...new Set([
        ...(appOrigin ? [appOrigin] : []),
        ...list(env.MCP_ALLOWED_ORIGINS),
      ]),
    ],
    allowHttp: env.MCP_ALLOW_HTTP === "true",
    ratePerMin: num(env.MCP_RATE_LIMIT_PER_MIN, 60, 1, 10_000),
    maxBodyBytes: num(
      env.MCP_MAX_BODY_BYTES,
      256 * 1024,
      1024,
      4 * 1024 * 1024,
    ),
    toolTimeoutMs: num(env.MCP_TOOL_TIMEOUT_MS, 20_000, 1000, 120_000),
    pageMax: 50,
  };
}

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK.test(host.toLowerCase());
}

const first = (v: string | null) => v?.split(",")[0]?.trim() || null;

export interface TransportCheck {
  ok: boolean;
  status?: number;
  error?: string;
  host: string;
  origin: string | null;
}

/**
 * HTTPS obrigatório (exceto loopback ou MCP_ALLOW_HTTP=true em teste), Host na
 * lista permitida e Origin, quando enviado, também permitido.
 */
export function checkTransport(
  req: { url: string; headers: Headers },
  cfg: McpConfig,
): TransportCheck {
  const u = new URL(req.url);
  const host = (
    first(req.headers.get("x-forwarded-host")) ??
    first(req.headers.get("host")) ??
    u.host
  ).toLowerCase();
  const proto = (
    first(req.headers.get("x-forwarded-proto")) ?? u.protocol.replace(":", "")
  ).toLowerCase();
  const origin = req.headers.get("origin")?.trim().toLowerCase() || null;
  const loopback = isLoopbackHost(host);

  if (proto !== "https" && !loopback && !cfg.allowHttp) {
    return {
      ok: false,
      status: 403,
      error: "O MCP só aceita HTTPS.",
      host,
      origin,
    };
  }
  if (!loopback && !cfg.allowedHosts.includes(host)) {
    return {
      ok: false,
      status: 403,
      error: cfg.allowedHosts.length
        ? "Host não permitido para o MCP."
        : "Host não permitido: configure APP_URL (ou MCP_ALLOWED_HOSTS) com o domínio público.",
      host,
      origin,
    };
  }
  if (origin && origin !== "null") {
    const selfOrigin = `${proto}://${host}`;
    if (origin !== selfOrigin && !cfg.allowedOrigins.includes(origin)) {
      return {
        ok: false,
        status: 403,
        error: "Origem não permitida para o MCP.",
        host,
        origin,
      };
    }
  } else if (origin === "null") {
    return {
      ok: false,
      status: 403,
      error: "Origem não permitida para o MCP.",
      host,
      origin,
    };
  }
  return { ok: true, host, origin };
}

export function securityHeaders(): Record<string, string> {
  return {
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
    "cross-origin-resource-policy": "same-origin",
  };
}

/** CORS só para origens explicitamente permitidas (MCP_ALLOWED_ORIGINS). */
export function corsHeaders(
  origin: string | null,
  cfg: McpConfig,
): Record<string, string> {
  if (!origin || !cfg.allowedOrigins.includes(origin)) return {};
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers":
      "authorization, content-type, accept, mcp-protocol-version, mcp-session-id",
    "access-control-expose-headers": "mcp-session-id",
    "access-control-max-age": "600",
    vary: "Origin",
  };
}

export function clientIp(headers: Headers): string | null {
  return (
    first(headers.get("x-forwarded-for")) ?? headers.get("x-real-ip") ?? null
  );
}

/** Janela deslizante de 1 minuto por chave (memória do processo). */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(
    private readonly perMin: number,
    private readonly windowMs = 60_000,
  ) {}

  take(id: string, now = Date.now()): { ok: boolean; retryAfterSec: number } {
    const since = now - this.windowMs;
    const arr = (this.hits.get(id) ?? []).filter((t) => t > since);
    if (arr.length >= this.perMin) {
      this.hits.set(id, arr);
      return {
        ok: false,
        retryAfterSec: Math.max(
          1,
          Math.ceil((arr[0] + this.windowMs - now) / 1000),
        ),
      };
    }
    arr.push(now);
    this.hits.set(id, arr);
    if (this.hits.size > 5000)
      for (const [k, v] of this.hits)
        if (!v.some((t) => t > since)) this.hits.delete(k);
    return { ok: true, retryAfterSec: 0 };
  }
}

const SECRET_KEY =
  /(pass(word|wd)?|senha|secret|token|api[_-]?key|authorization|cookie|credential|bearer|private)/i;

/** Resumo dos parâmetros para a auditoria: sem segredos, textos curtos, profundidade limitada. */
export function redactParams(v: unknown, depth = 0): unknown {
  if (v === null || v === undefined) return v ?? null;
  if (typeof v === "string") {
    const s = maskSecrets(v).replace(/\bahm_[A-Za-z0-9_-]{6,}/g, "ahm_****");
    return s.length > 200 ? `${s.slice(0, 200)}… (${s.length} caracteres)` : s;
  }
  if (typeof v === "number" || typeof v === "boolean") return v;
  if (depth >= 3) return "…";
  if (Array.isArray(v))
    return v.slice(0, 10).map((x) => redactParams(x, depth + 1));
  if (typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(
      0,
      30,
    )) {
      out[k] = SECRET_KEY.test(k) ? "****" : redactParams(x, depth + 1);
    }
    return out;
  }
  return String(v);
}

/** Saída para o cliente MCP: segredos mascarados em qualquer texto. */
export function maskOutput(text: string): string {
  return maskSecrets(text).replace(/\bahm_[A-Za-z0-9_-]{6,}/g, "ahm_****");
}

/** Cursor opaco de paginação (deslocamento). */
export function encodeCursor(offset: number): string {
  return Buffer.from(`o:${offset}`).toString("base64url");
}

export function decodeCursor(c: string | undefined | null): number {
  if (!c) return 0;
  const m = /^o:(\d{1,7})$/.exec(Buffer.from(c, "base64url").toString("utf8"));
  return m ? Number(m[1]) : 0;
}

export function pageLimit(
  limit: number | undefined,
  cfg: Pick<McpConfig, "pageMax">,
  def = 20,
): number {
  return Math.max(1, Math.min(cfg.pageMax, Math.floor(limit ?? def)));
}
