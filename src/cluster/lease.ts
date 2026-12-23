// Travas com prazo entre hosts (tabela ClusterLease), no relógio do banco.
// Uso: laços que devem rodar em UM host por vez (watchdog, agendador, fila de
// reanálise) e trabalhos que não podem rodar duas vezes ao mesmo tempo
// (reanálise de uma execução). Quem segura renova; se o host cair, a trava
// vence sozinha e outro host assume. SOMENTE NO SERVIDOR.
import type { PrismaClient } from "@prisma/client";

type Db = Pick<PrismaClient, "$queryRaw" | "$executeRaw">;

const ms = (n: number) => Math.max(1, Math.round(n));

/**
 * Pega (ou renova) a trava `name` por ttlMs. true = este holder está com ela.
 * Atômico: INSERT … ON CONFLICT só sobrescreve trava vencida ou do mesmo holder.
 */
export async function acquireLease(db: Db, name: string, holder: string, ttlMs: number): Promise<boolean> {
  const rows = await db.$queryRaw<{ holder: string }[]>`
    INSERT INTO "ClusterLease" ("name", "holder", "until", "updatedAt")
    VALUES (${name}, ${holder}, (now() AT TIME ZONE 'UTC') + (${ms(ttlMs)}::integer * interval '1 millisecond'), (now() AT TIME ZONE 'UTC'))
    ON CONFLICT ("name") DO UPDATE
       SET "holder" = EXCLUDED."holder", "until" = EXCLUDED."until", "updatedAt" = EXCLUDED."updatedAt"
     WHERE "ClusterLease"."until" < (now() AT TIME ZONE 'UTC') OR "ClusterLease"."holder" = EXCLUDED."holder"
    RETURNING "holder"`;
  return rows.length === 1 && rows[0].holder === holder;
}

/** Solta a trava (só se ainda for deste holder). */
export async function releaseLease(db: Db, name: string, holder: string): Promise<void> {
  await db.$executeRaw`DELETE FROM "ClusterLease" WHERE "name" = ${name} AND "holder" = ${holder}`;
}

/** Roda fn só se conseguir a trava; devolve null quando outro host está com ela. */
export async function withLease<T>(db: Db, name: string, holder: string, ttlMs: number, fn: () => Promise<T>, opts: { release?: boolean } = {}): Promise<T | null> {
  if (!(await acquireLease(db, name, holder, ttlMs))) return null;
  try {
    return await fn();
  } finally {
    if (opts.release) await releaseLease(db, name, holder).catch(() => undefined);
  }
}

/** Faxina: travas vencidas há mais de um dia. */
export async function purgeLeases(db: Db): Promise<number> {
  return db.$executeRaw`DELETE FROM "ClusterLease" WHERE "until" < (now() AT TIME ZONE 'UTC') - interval '1 day'`;
}
