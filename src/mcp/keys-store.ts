// Gestão das chaves MCP (servidor, só administrador). A chave completa só sai
// do servidor na resposta de criação/giro; depois disso só o prefixo existe.
import { prisma } from "@/persistence/db";
import {
  generateMcpKey,
  keyState,
  normalizeScopes,
  type McpScope,
} from "./keys";

export interface NewKeyInput {
  name: string;
  scope: McpScope;
  expiresInDays?: number | null;
}

export async function createKey(
  input: NewKeyInput,
  by: string,
  rotatedFromId?: string,
) {
  const scopes = normalizeScopes([input.scope]);
  if (!scopes.length) throw new Error("Escopo inválido.");
  const { key, hash, prefix } = generateMcpKey();
  const expiresAt = input.expiresInDays
    ? new Date(Date.now() + input.expiresInDays * 86_400_000)
    : null;
  const row = await prisma.mcpKey.create({
    data: {
      name: input.name.trim().slice(0, 80),
      prefix,
      hash,
      scopes,
      createdBy: by,
      expiresAt,
      rotatedFromId: rotatedFromId ?? null,
    },
  });
  await prisma.event.create({
    data: {
      type: "MCP_KEY_CREATED",
      summary: `${by} criou a chave MCP "${row.name}" (${prefix}, ${scopes.join(", ")}).`,
      data: { keyId: row.id, prefix, scopes, by },
    },
  });
  return {
    id: row.id,
    name: row.name,
    prefix,
    scopes,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    key,
  };
}

export async function revokeKey(id: string, by: string) {
  const k = await prisma.mcpKey.findUnique({ where: { id } });
  if (!k) throw new Error("Chave não encontrada.");
  if (k.revokedAt) return k;
  const row = await prisma.mcpKey.update({
    where: { id },
    data: { revokedAt: new Date(), revokedBy: by },
  });
  await prisma.event.create({
    data: {
      type: "MCP_KEY_REVOKED",
      summary: `${by} revogou a chave MCP "${k.name}" (${k.prefix}).`,
      data: { keyId: id, prefix: k.prefix, by },
    },
  });
  return row;
}

/** Gira: cria uma chave nova com o mesmo nome/escopo/validade e revoga a antiga na hora. */
export async function rotateKey(id: string, by: string) {
  const k = await prisma.mcpKey.findUnique({ where: { id } });
  if (!k) throw new Error("Chave não encontrada.");
  if (keyState(k) !== "active")
    throw new Error("Só uma chave ativa pode ser girada. Crie uma nova.");
  const scope = normalizeScopes(k.scopes)[0];
  if (!scope) throw new Error("Chave sem escopo válido.");
  const days = k.expiresAt
    ? Math.max(
        1,
        Math.round(
          (k.expiresAt.getTime() - k.createdAt.getTime()) / 86_400_000,
        ),
      )
    : null;
  const created = await createKey(
    { name: k.name, scope, expiresInDays: days },
    by,
    k.id,
  );
  await revokeKey(k.id, by);
  return created;
}

export async function listKeys() {
  const rows = await prisma.mcpKey.findMany({
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  const now = new Date();
  return rows.map((k) => ({
    id: k.id,
    name: k.name,
    prefix: k.prefix,
    scopes: k.scopes,
    state: keyState(k, now),
    createdBy: k.createdBy,
    createdAt: k.createdAt.toISOString(),
    lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
    lastUsedIp: k.lastUsedIp,
    expiresAt: k.expiresAt?.toISOString() ?? null,
    revokedAt: k.revokedAt?.toISOString() ?? null,
    revokedBy: k.revokedBy,
  }));
}

export async function recentAudit(limit = 50) {
  const rows = await prisma.mcpAudit.findMany({
    orderBy: { createdAt: "desc" },
    take: limit,
    include: { key: { select: { name: true } } },
  });
  return rows.map((a) => ({
    id: a.id,
    at: a.createdAt.toISOString(),
    key: a.key?.name ?? null,
    keyPrefix: a.keyPrefix,
    method: a.method,
    target: a.target,
    result: a.result,
    error: a.error,
    durationMs: a.durationMs,
    ip: a.ip,
  }));
}
