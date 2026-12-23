// Chaves de acesso MCP (puro, sem banco). A chave inteira só existe na resposta
// de criação; o banco guarda o hash SHA-256 e um prefixo curto para a lista.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const MCP_SCOPES = [
  "agenthub:read",
  "agenthub:write",
  "agenthub:admin",
] as const;
export type McpScope = (typeof MCP_SCOPES)[number];

export const SCOPE_LABEL: Record<McpScope, string> = {
  "agenthub:read": "Leitura",
  "agenthub:write": "Leitura e ações seguras",
  "agenthub:admin": "Administração (inclui leitura e ações)",
};

const RANK: Record<McpScope, number> = {
  "agenthub:read": 1,
  "agenthub:write": 2,
  "agenthub:admin": 3,
};

/** Hierarquia: admin ⊇ write ⊇ read. */
export function hasScope(granted: readonly string[], need: McpScope): boolean {
  return granted.some((s) => (RANK as Record<string, number>)[s] >= RANK[need]);
}

/** Escopos válidos, sem repetição; o mais alto já implica os de baixo. */
export function normalizeScopes(input: readonly string[]): McpScope[] {
  const ok = MCP_SCOPES.filter((s) => input.includes(s));
  if (!ok.length) return [];
  const top = ok.reduce((a, b) => (RANK[b] > RANK[a] ? b : a));
  return [top];
}

export const KEY_PREFIX = "ahm_";

export function generateMcpKey(): {
  key: string;
  hash: string;
  prefix: string;
} {
  const key = `${KEY_PREFIX}${randomBytes(32).toString("base64url")}`;
  return { key, hash: hashMcpKey(key), prefix: displayPrefix(key) };
}

export function hashMcpKey(key: string): string {
  return createHash("sha256").update(key, "utf8").digest("hex");
}

/** "ahm_AbCd12…": suficiente para reconhecer, inútil para usar. */
export function displayPrefix(key: string): string {
  return `${key.slice(0, KEY_PREFIX.length + 6)}…`;
}

export function looksLikeMcpKey(s: string): boolean {
  return /^ahm_[A-Za-z0-9_-]{40,60}$/.test(s);
}

/** Extrai a chave do cabeçalho Authorization: Bearer. Nada de chave na URL. */
export function parseBearer(header: string | null | undefined): string | null {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header ?? "");
  return m && looksLikeMcpKey(m[1]) ? m[1] : null;
}

export function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && timingSafeEqual(x, y);
}

export interface KeyRow {
  revokedAt: Date | null;
  expiresAt: Date | null;
}

export function keyState(
  k: KeyRow,
  now = new Date(),
): "active" | "revoked" | "expired" {
  if (k.revokedAt) return "revoked";
  if (k.expiresAt && k.expiresAt <= now) return "expired";
  return "active";
}
