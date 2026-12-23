// Limite por minuto comum a todos os hosts (tabela RateCounter, janela fixa de
// 1 minuto no relógio do banco). Se o banco falhar, cai para o limite em
// memória do processo — nunca fica sem limite. SOMENTE NO SERVIDOR.
import type { PrismaClient } from "@prisma/client";
import { RateLimiter } from "@/mcp/guard";

type Db = Pick<PrismaClient, "$queryRaw" | "$executeRaw">;

export interface RateResult {
  ok: boolean;
  retryAfterSec: number;
  /** "shared" = contado no banco (todos os hosts); "local" = só este processo (banco indisponível) */
  scope: "shared" | "local";
}

export class SharedRateLimiter {
  private readonly fallback: RateLimiter;
  private lastPurge = 0;

  constructor(
    private readonly db: Db,
    readonly perMin: number,
    private readonly namespace: string,
  ) {
    this.fallback = new RateLimiter(perMin);
  }

  async take(id: string): Promise<RateResult> {
    try {
      const rows = await this.db.$queryRaw<{ count: number; left_ms: number }[]>`
        INSERT INTO "RateCounter" ("key", "window", "count")
        VALUES (${`${this.namespace}:${id}`}, date_trunc('minute', (now() AT TIME ZONE 'UTC')), 1)
        ON CONFLICT ("key", "window") DO UPDATE SET "count" = "RateCounter"."count" + 1
        RETURNING "count",
          (EXTRACT(EPOCH FROM (date_trunc('minute', (now() AT TIME ZONE 'UTC')) + interval '1 minute' - (now() AT TIME ZONE 'UTC'))) * 1000)::integer AS left_ms`;
      void this.purge();
      const r = rows[0];
      if (!r) throw new Error("sem resposta do contador");
      const count = Number(r.count);
      if (count > this.perMin) return { ok: false, retryAfterSec: Math.max(1, Math.ceil(Number(r.left_ms) / 1000)), scope: "shared" };
      return { ok: true, retryAfterSec: 0, scope: "shared" };
    } catch (e) {
      console.error("[limite] contador comum indisponível, usando o do processo:", (e as Error).message);
      return { ...this.fallback.take(id), scope: "local" };
    }
  }

  /** Apaga janelas velhas (no máximo 1x por minuto por processo). */
  private async purge() {
    const now = Date.now();
    if (now - this.lastPurge < 60_000) return;
    this.lastPurge = now;
    await this.db.$executeRaw`DELETE FROM "RateCounter" WHERE "window" < (now() AT TIME ZONE 'UTC') - interval '10 minutes'`.catch(() => undefined);
  }
}
