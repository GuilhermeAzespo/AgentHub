// Autenticação e auditoria do MCP (servidor). A chave é conferida no banco a
// cada requisição: revogar vale na hora, sem cache.
import { prisma } from "@/persistence/db";
import {
  hashMcpKey,
  keyState,
  normalizeScopes,
  parseBearer,
  type McpScope,
} from "./keys";
import { redactParams } from "./guard";

export interface McpCaller {
  keyId: string;
  keyName: string;
  prefix: string;
  scopes: McpScope[];
  createdBy: string;
  ip: string | null;
  /** quem aparece na atividade: "MCP · <nome da chave>" */
  actor: string;
}

export type AuthResult =
  | { ok: true; caller: McpCaller }
  | {
      ok: false;
      status: 401 | 403;
      error: string;
      keyId?: string;
      prefix?: string;
    };

export async function authenticate(
  authorization: string | null,
  ip: string | null,
  now = new Date(),
): Promise<AuthResult> {
  const key = parseBearer(authorization);
  if (!key)
    return {
      ok: false,
      status: 401,
      error:
        "Chave MCP ausente ou em formato inválido (use Authorization: Bearer).",
    };
  const row = await prisma.mcpKey.findUnique({
    where: { hash: hashMcpKey(key) },
  });
  if (!row) return { ok: false, status: 401, error: "Chave MCP inválida." };
  const state = keyState(row, now);
  if (state !== "active") {
    return {
      ok: false,
      status: 401,
      error:
        state === "revoked" ? "Chave MCP revogada." : "Chave MCP expirada.",
      keyId: row.id,
      prefix: row.prefix,
    };
  }
  const scopes = normalizeScopes(row.scopes);
  if (!scopes.length)
    return {
      ok: false,
      status: 403,
      error: "Chave MCP sem escopo válido.",
      keyId: row.id,
      prefix: row.prefix,
    };
  // Último uso: no máximo uma escrita por minuto por chave.
  if (
    !row.lastUsedAt ||
    now.getTime() - row.lastUsedAt.getTime() > 60_000 ||
    row.lastUsedIp !== ip
  ) {
    await prisma.mcpKey
      .update({
        where: { id: row.id },
        data: { lastUsedAt: now, lastUsedIp: ip },
      })
      .catch(() => undefined);
  }
  return {
    ok: true,
    caller: {
      keyId: row.id,
      keyName: row.name,
      prefix: row.prefix,
      scopes,
      createdBy: row.createdBy,
      ip,
      actor: `MCP · ${row.name}`,
    },
  };
}

export interface AuditEntry {
  keyId?: string | null;
  keyPrefix?: string | null;
  method: string;
  target?: string | null;
  params?: unknown;
  result: "ok" | "error" | "denied";
  error?: string | null;
  durationMs?: number;
  ip?: string | null;
}

export async function audit(e: AuditEntry): Promise<void> {
  await prisma.mcpAudit
    .create({
      data: {
        keyId: e.keyId ?? null,
        keyPrefix: e.keyPrefix ?? null,
        method: e.method.slice(0, 80),
        target: e.target?.slice(0, 120) ?? null,
        params:
          e.params === undefined
            ? undefined
            : (redactParams(e.params) as object),
        result: e.result,
        error: e.error ? String(redactParams(e.error)).slice(0, 500) : null,
        durationMs: Math.max(0, Math.round(e.durationMs ?? 0)),
        ip: e.ip ?? null,
      },
    })
    .catch((err) =>
      console.error("[mcp] falha ao gravar auditoria:", (err as Error).message),
    );
}
