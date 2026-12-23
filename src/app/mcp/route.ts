// Endpoint MCP (Streamable HTTP, sem sessão): POST /mcp com Authorization: Bearer <chave MCP>.
// Ordem das barreiras: transporte (HTTPS, Host, Origin) → tamanho → chave → limite por chave.
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { authenticate, audit } from "@/mcp/auth";
import {
  checkTransport,
  clientIp,
  corsHeaders,
  mcpConfig,
  securityHeaders,
  type McpConfig,
} from "@/mcp/guard";
import { buildMcpServer } from "@/mcp/server";
import { SharedRateLimiter } from "@/cluster/rate";
import { prisma } from "@/persistence/db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Limites contados no banco: valem para todos os hosts juntos (não "60 por host").
const g = globalThis as unknown as {
  __agenthubMcpLimits?: {
    key: SharedRateLimiter;
    fail: SharedRateLimiter;
    perMin: number;
  };
};
function limiters(cfg: McpConfig) {
  if (
    !g.__agenthubMcpLimits ||
    g.__agenthubMcpLimits.perMin !== cfg.ratePerMin
  ) {
    g.__agenthubMcpLimits = {
      key: new SharedRateLimiter(prisma, cfg.ratePerMin, "mcp:key"),
      fail: new SharedRateLimiter(prisma, 30, "mcp:fail"),
      perMin: cfg.ratePerMin,
    };
  }
  return g.__agenthubMcpLimits;
}

const HANDLED_IN_TOOL = new Set([
  "tools/call",
  "resources/read",
  "prompts/get",
]);

function reply(
  status: number,
  message: string,
  extra: Record<string, string> = {},
  code = -32000,
): Response {
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id: null }),
    {
      status,
      headers: {
        "content-type": "application/json",
        ...securityHeaders(),
        ...extra,
      },
    },
  );
}

export async function POST(req: Request): Promise<Response> {
  const t0 = Date.now();
  const cfg = mcpConfig();
  const tc = checkTransport(req, cfg);
  const cors = corsHeaders(tc.origin, cfg);
  const ip = clientIp(req.headers);
  if (!tc.ok)
    return reply(tc.status ?? 403, tc.error ?? "Acesso negado.", cors);

  const lim = limiters(cfg);
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > cfg.maxBodyBytes)
    return reply(
      413,
      `Requisição grande demais (limite ${cfg.maxBodyBytes} bytes).`,
      cors,
    );

  const auth = await authenticate(req.headers.get("authorization"), ip);
  if (!auth.ok) {
    const failKey = `ip:${ip ?? "?"}`;
    const f = await lim.fail.take(failKey);
    await audit({
      keyId: auth.keyId ?? null,
      keyPrefix: auth.prefix ?? null,
      method: "auth",
      result: "denied",
      error: auth.error,
      durationMs: Date.now() - t0,
      ip,
    });
    if (!f.ok)
      return reply(
        429,
        "Muitas tentativas sem chave válida. Tente mais tarde.",
        { ...cors, "retry-after": String(f.retryAfterSec) },
      );
    return reply(auth.status, auth.error, {
      ...cors,
      "www-authenticate": 'Bearer realm="agenthub-mcp"',
    });
  }
  const caller = auth.caller;

  const rl = await lim.key.take(caller.keyId);
  if (!rl.ok) {
    await audit({
      keyId: caller.keyId,
      keyPrefix: caller.prefix,
      method: "rate_limit",
      result: "denied",
      error: `limite de ${cfg.ratePerMin}/min`,
      ip,
    });
    return reply(
      429,
      `Limite de ${cfg.ratePerMin} requisições por minuto para esta chave.`,
      { ...cors, "retry-after": String(rl.retryAfterSec) },
    );
  }

  const raw = await req.text();
  if (Buffer.byteLength(raw, "utf8") > cfg.maxBodyBytes)
    return reply(
      413,
      `Requisição grande demais (limite ${cfg.maxBodyBytes} bytes).`,
      cors,
    );
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return reply(400, "JSON inválido.", cors, -32700);
  }
  const messages = (Array.isArray(body) ? body : [body]) as {
    method?: unknown;
  }[];
  if (messages.length > 20)
    return reply(
      400,
      "Lote grande demais (máximo 20 mensagens).",
      cors,
      -32600,
    );

  const server = buildMcpServer(caller, cfg);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  try {
    await server.connect(transport);
    const res = await transport.handleRequest(req, { parsedBody: body });
    const out = res.body ? await res.text() : null;
    for (const m of messages) {
      const method = typeof m?.method === "string" ? m.method : null;
      if (
        method &&
        !HANDLED_IN_TOOL.has(method) &&
        !method.startsWith("notifications/")
      ) {
        await audit({
          keyId: caller.keyId,
          keyPrefix: caller.prefix,
          method,
          result: res.status < 400 ? "ok" : "error",
          durationMs: Date.now() - t0,
          ip,
        });
      }
    }
    const headers = new Headers(res.headers);
    for (const [k, v] of Object.entries({ ...securityHeaders(), ...cors }))
      headers.set(k, v);
    return new Response(out, { status: res.status, headers });
  } catch (e) {
    console.error("[mcp] erro no transporte:", e);
    return reply(500, "Erro interno no servidor MCP.", cors, -32603);
  } finally {
    await server.close().catch(() => undefined);
  }
}

export async function OPTIONS(req: Request): Promise<Response> {
  const cfg = mcpConfig();
  const tc = checkTransport(req, cfg);
  const cors = corsHeaders(tc.origin, cfg);
  if (!tc.ok || !Object.keys(cors).length)
    return new Response(null, { status: 403, headers: securityHeaders() });
  return new Response(null, {
    status: 204,
    headers: { ...securityHeaders(), ...cors },
  });
}

// Modo sem sessão: não há fluxo SSE (GET) nem encerramento de sessão (DELETE).
const notAllowed = () =>
  reply(405, "Método não permitido. Use POST.", { allow: "POST, OPTIONS" });
export const GET = notAllowed;
export const DELETE = notAllowed;
