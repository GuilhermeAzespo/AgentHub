// Lado servidor dos provedores de IA: configurações da tela (banco), chaves
// cifradas, registro de cada chamada (LlmCall) e saúde dos provedores.
// SOMENTE NO SERVIDOR: as chaves nunca saem daqui.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/persistence/db";
import { workspaceRoot } from "@/code/workspace";
import { ALL_PROVIDERS, isProviderId, type ProviderId } from "@/providers/catalog";
import { cachedLlmSettings, setCachedLlmSettings, type StoredLlmSettings } from "@/providers/settings";
import type { CallLogger, HealthPatch, LlmCallLog } from "@/providers/router";
import { scrubSecrets } from "@/providers/adapters";

const SETTINGS_KEY = "llm";
const REFRESH_MS = 30_000;

// ---------------------------------------------------------------- cifragem
let keyCache: Buffer | null = null;

/**
 * Chave de cifragem: SETTINGS_ENCRYPTION_KEY (recomendado) ou um arquivo gerado
 * uma vez no volume persistente dos workspaces (fica fora do banco: um dump do
 * banco sozinho não revela as chaves de API).
 */
function encryptionKey(): Buffer {
  if (keyCache) return keyCache;
  const env = process.env.SETTINGS_ENCRYPTION_KEY?.trim();
  if (env) {
    keyCache = createHash("sha256").update(env).digest();
    return keyCache;
  }
  const dir = path.join(workspaceRoot(), ".keys");
  const file = path.join(dir, "settings.key");
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, randomBytes(32).toString("base64"), { mode: 0o600 });
    try {
      chmodSync(file, 0o600);
    } catch {
      /* Windows */
    }
  }
  keyCache = createHash("sha256").update(readFileSync(file, "utf8").trim()).digest();
  return keyCache;
}

function encrypt(plain: string) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const cipher = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return { cipher: cipher.toString("base64"), iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64") };
}

function decrypt(row: { cipher: string; iv: string; tag: string }): string | null {
  try {
    const d = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(row.iv, "base64"));
    d.setAuthTag(Buffer.from(row.tag, "base64"));
    return Buffer.concat([d.update(Buffer.from(row.cipher, "base64")), d.final()]).toString("utf8");
  } catch {
    // chave de cifragem trocada: a chave salva fica ilegível (aparece como não configurada)
    return null;
  }
}

// ---------------------------------------------------------------- carregar / salvar
let loading: Promise<void> | null = null;

async function load() {
  const [row, secrets] = await Promise.all([
    prisma.appSetting.findUnique({ where: { key: SETTINGS_KEY } }),
    prisma.providerSecret.findMany(),
  ]);
  const keys: Partial<Record<ProviderId, string>> = {};
  for (const s of secrets) {
    if (!isProviderId(s.provider)) continue;
    const v = decrypt(s);
    if (v) keys[s.provider] = v;
  }
  setCachedLlmSettings(((row?.value ?? {}) as StoredLlmSettings) || {}, keys);
}

/** Garante a configuração em memória (recarrega a cada 30 s). Nunca lança. */
export async function ensureLlmSettings(force = false): Promise<void> {
  const c = cachedLlmSettings();
  if (!force && c && Date.now() - c.at < REFRESH_MS) return;
  if (!process.env.DATABASE_URL) return;
  loading ??= load()
    .catch((e) => console.error("[ia] não foi possível ler as configurações de IA:", (e as Error).message))
    .finally(() => {
      loading = null;
    });
  await loading;
}

export async function readStoredSettings(): Promise<StoredLlmSettings> {
  const row = await prisma.appSetting.findUnique({ where: { key: SETTINGS_KEY } });
  return ((row?.value ?? {}) as StoredLlmSettings) || {};
}

export async function saveStoredSettings(patch: StoredLlmSettings, by: string) {
  const current = await readStoredSettings();
  const next: StoredLlmSettings = { ...current, ...patch };
  await prisma.appSetting.upsert({
    where: { key: SETTINGS_KEY },
    create: { key: SETTINGS_KEY, value: next as unknown as Prisma.InputJsonValue, updatedBy: by },
    update: { value: next as unknown as Prisma.InputJsonValue, updatedBy: by },
  });
  await ensureLlmSettings(true);
  return next;
}

export async function saveProviderKey(provider: ProviderId, value: string | null, by: string) {
  if (value === null) {
    await prisma.providerSecret.deleteMany({ where: { provider } });
  } else {
    const enc = encrypt(value.trim());
    await prisma.providerSecret.upsert({ where: { provider }, create: { provider, ...enc, updatedBy: by }, update: { ...enc, updatedBy: by } });
  }
  await prisma.providerHealth.upsert({
    where: { provider },
    create: { provider, status: "unknown" },
    update: { status: "unknown", lastError: null, cooldownUntil: null },
  });
  await ensureLlmSettings(true);
}

/** Só a origem da chave (nunca o valor). */
export async function keySources(): Promise<Record<ProviderId, "painel" | "ambiente" | null>> {
  await ensureLlmSettings();
  const stored = cachedLlmSettings()?.keys ?? {};
  const out = {} as Record<ProviderId, "painel" | "ambiente" | null>;
  const { PROVIDERS } = await import("@/providers/catalog");
  for (const id of ALL_PROVIDERS) out[id] = stored[id] ? "painel" : process.env[PROVIDERS[id].keyEnv]?.trim() ? "ambiente" : null;
  return out;
}

// ---------------------------------------------------------------- registro e saúde
/**
 * Campos de ProviderHealth a partir de um evento. Sucesso limpa o breaker e a
 * previsão, mas mantém o último erro (com horário) para o diagnóstico.
 */
export function healthData(patch: HealthPatch, now = new Date()) {
  if (patch.ok) {
    return { status: patch.status, lastOkAt: now, lastCheckAt: now, cooldownUntil: null, retryAt: null, retrySource: null, breakerKind: null, breakerReason: null, ...(patch.model ? { lastModel: patch.model } : {}) };
  }
  return {
    status: patch.status,
    lastCheckAt: now,
    ...(patch.error !== undefined ? { lastError: patch.error ? scrubSecrets(patch.error).slice(0, 500) : null, lastErrorAt: now, breakerReason: patch.error ? scrubSecrets(patch.error).slice(0, 200) : null } : {}),
    ...(patch.cause !== undefined ? { lastErrorCause: patch.cause } : {}),
    ...(patch.httpStatus !== undefined ? { lastHttpStatus: patch.httpStatus } : {}),
    ...(patch.model !== undefined ? { lastModel: patch.model } : {}),
    ...(patch.cooldownUntil !== undefined ? { cooldownUntil: patch.cooldownUntil } : {}),
    ...(patch.retryAt !== undefined ? { retryAt: patch.retryAt, retrySource: patch.retrySource ?? null } : {}),
    ...(patch.breakerKind !== undefined ? { breakerKind: patch.breakerKind } : {}),
  };
}

export const prismaCallLogger: CallLogger = {
  log(e: LlmCallLog) {
    void prisma.llmCall
      .create({
        data: {
          ...e,
          error: e.error ? scrubSecrets(e.error).slice(0, 1000) : null,
          errorKind: e.errorKind ?? null,
          errorCause: e.errorCause ?? null,
          httpStatus: e.httpStatus ?? null,
          benchmarkId: e.benchmarkId ?? null,
        },
      })
      .catch((err) => console.error("[ia] falha ao registrar chamada:", (err as Error).message));
  },
  health(provider, patch) {
    void prisma.providerHealth.upsert({ where: { provider }, create: { provider, ...healthData(patch) }, update: healthData(patch) }).catch(() => undefined);
  },
};

/** Gasto em modelos pagos numa missão (para o orçamento do perfil pago). */
export async function paidSpentUsd(missionId: string): Promise<number> {
  const r = await prisma.llmCall.aggregate({ where: { missionId, provider: { in: ["anthropic", "openai"] } }, _sum: { costUsd: true } });
  return r._sum.costUsd ?? 0;
}
