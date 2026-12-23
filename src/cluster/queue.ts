// Fila de missões entre hosts. SOMENTE NO SERVIDOR.
//
// Como funciona:
//  - "Iniciar/Retomar" (e as retomadas automáticas) põem a missão na fila
//    (Mission.queuedAt) e o host que recebeu o pedido tenta rodar na hora;
//  - cada host com worker ligado olha a fila a cada poucos segundos e pega o
//    que couber na sua capacidade (MISSION_WORKER_CONCURRENCY);
//  - pegar = reivindicação atômica no banco (Store.claimMission): nunca dois
//    hosts na mesma missão;
//  - missão com workspace de código só vai para um host que enxerga a pasta
//    dela (volume compartilhado, ou o próprio host que criou);
//  - cada host registra um sinal de vida em WorkerNode (tela "Workers").
import type { PrismaClient } from "@prisma/client";
import { RUNNER_ID, hostName } from "./identity";
import { WorkspaceFS } from "@/code/workspace";

type Db = Pick<PrismaClient, "$queryRaw" | "$executeRaw">;

const num = (v: string | undefined, def: number, min: number, max: number) => {
  const n = Number(v);
  return Number.isFinite(n) && v !== undefined && v !== "" ? Math.min(max, Math.max(min, Math.round(n))) : def;
};

export interface WorkerConfig {
  /** este host roda missões (false = só interface/API) */
  enabled: boolean;
  /** missões ao mesmo tempo neste host */
  concurrency: number;
  /** de quanto em quanto tempo olha a fila */
  pollMs: number;
  /** retomadas automáticas em outro host por missão, depois de queda (0 = nunca, sempre pede você) */
  maxRecoveries: number;
}

export function workerConfig(env: Record<string, string | undefined> = process.env): WorkerConfig {
  return {
    enabled: env.MISSION_WORKER_ENABLED !== "false",
    concurrency: num(env.MISSION_WORKER_CONCURRENCY, 3, 1, 20),
    pollMs: num(env.MISSION_QUEUE_POLL_MS, 5_000, 1_000, 60_000),
    maxRecoveries: num(env.MISSION_AUTO_RECOVERIES, 2, 0, 10),
  };
}

/** Sinal de vida do worker é considerado perdido depois disso (3 sinais). */
export function workerStaleMs(cfg: WorkerConfig = workerConfig()): number {
  return Math.max(30_000, cfg.pollMs * 3);
}

/**
 * Põe a missão na fila (mantém a posição se já estava). resetRecoveries: decisão
 * sua (Retomar/aprovar) zera as retomadas automáticas. false = missão encerrada.
 */
export async function enqueueMission(db: Db, missionId: string, opts: { resetRecoveries?: boolean } = {}): Promise<boolean> {
  const reset = !!opts.resetRecoveries;
  const n = await db.$executeRaw`
    UPDATE "Mission"
       SET "queuedAt" = COALESCE("queuedAt", (now() AT TIME ZONE 'UTC')),
           "recoveries" = CASE WHEN ${reset} THEN 0 ELSE "recoveries" END,
           "updatedAt" = (now() AT TIME ZONE 'UTC')
     WHERE "id" = ${missionId} AND "status" NOT IN ('COMPLETED', 'FAILED', 'CANCELLED')`;
  return n === 1;
}

export interface QueueCandidate {
  id: string;
  workspaceId: string | null;
}

/**
 * Missões na fila que ninguém vivo está rodando, mais antigas primeiro.
 * Fica de fora a espera por cota com horário futuro (a retomada por cota cuida).
 */
export async function queueCandidates(db: Db, staleMs: number, limit: number): Promise<QueueCandidate[]> {
  const rows = await db.$queryRaw<{ id: string; workspaceId: string | null }[]>`
    SELECT m."id", w."id" AS "workspaceId"
      FROM "Mission" m
      LEFT JOIN "MissionWorkspace" w ON w."missionId" = m."id"
     WHERE m."queuedAt" IS NOT NULL
       AND m."status" NOT IN ('COMPLETED', 'FAILED', 'CANCELLED')
       AND NOT (m."status" = 'PAUSED' AND m."resumeAt" IS NOT NULL AND m."resumeAt" > (now() AT TIME ZONE 'UTC'))
       AND (m."runnerId" IS NULL OR m."heartbeatAt" IS NULL
            OR m."heartbeatAt" < (now() AT TIME ZONE 'UTC') - (${Math.max(1, Math.round(staleMs))}::integer * interval '1 millisecond'))
     ORDER BY m."queuedAt" ASC
     LIMIT ${Math.max(1, Math.min(100, Math.round(limit)))}`;
  return rows;
}

/** Este host enxerga os arquivos da missão? (sem workspace = sim) */
export async function canSeeWorkspace(workspaceId: string | null, root?: string): Promise<boolean> {
  if (!workspaceId) return true;
  try {
    return await new WorkspaceFS(workspaceId, root).exists();
  } catch {
    return false;
  }
}

/** Registra/renova o sinal de vida deste host em WorkerNode. */
export async function recordWorker(db: Db, info: { acceptsMissions: boolean; capacity: number; running: number }): Promise<void> {
  const pid = typeof process !== "undefined" ? process.pid : 0;
  await db.$executeRaw`
    INSERT INTO "WorkerNode" ("id", "host", "pid", "acceptsMissions", "capacity", "running", "startedAt", "heartbeatAt")
    VALUES (${RUNNER_ID}, ${hostName()}, ${pid}, ${info.acceptsMissions}, ${info.capacity}, ${info.running}, (now() AT TIME ZONE 'UTC'), (now() AT TIME ZONE 'UTC'))
    ON CONFLICT ("id") DO UPDATE
       SET "acceptsMissions" = EXCLUDED."acceptsMissions", "capacity" = EXCLUDED."capacity",
           "running" = EXCLUDED."running", "heartbeatAt" = EXCLUDED."heartbeatAt"`;
}

/** Faxina: workers sem sinal há mais de um dia. */
export async function purgeWorkers(db: Db): Promise<number> {
  return db.$executeRaw`DELETE FROM "WorkerNode" WHERE "heartbeatAt" < (now() AT TIME ZONE 'UTC') - interval '1 day'`;
}

export interface WorkerView {
  id: string;
  host: string;
  pid: number;
  acceptsMissions: boolean;
  capacity: number;
  running: number;
  startedAt: Date;
  heartbeatAt: Date;
  /** sinal recente (no relógio do banco) */
  alive: boolean;
  /** é este processo */
  self: boolean;
}

/** Workers conhecidos (últimas 24 h), vivos primeiro. */
export async function listWorkers(db: Db, staleMs = workerStaleMs()): Promise<WorkerView[]> {
  const rows = await db.$queryRaw<Omit<WorkerView, "self">[]>`
    SELECT "id", "host", "pid", "acceptsMissions", "capacity", "running", "startedAt", "heartbeatAt",
           ("heartbeatAt" >= (now() AT TIME ZONE 'UTC') - (${Math.max(1, Math.round(staleMs))}::integer * interval '1 millisecond')) AS "alive"
      FROM "WorkerNode"
     WHERE "heartbeatAt" >= (now() AT TIME ZONE 'UTC') - interval '1 day'
     ORDER BY "alive" DESC, "host" ASC, "startedAt" DESC
     LIMIT 50`;
  return rows.map((r) => ({ ...r, pid: Number(r.pid), capacity: Number(r.capacity), running: Number(r.running), self: r.id === RUNNER_ID }));
}

/** Quantas missões estão na fila esperando worker (para a tela). */
export async function queueDepth(db: Db): Promise<number> {
  const rows = await db.$queryRaw<{ n: bigint | number }[]>`
    SELECT COUNT(*) AS "n" FROM "Mission" WHERE "queuedAt" IS NOT NULL AND "status" NOT IN ('COMPLETED', 'FAILED', 'CANCELLED')`;
  return Number(rows[0]?.n ?? 0);
}

/**
 * Uma volta do worker: sinal de vida + pega da fila o que couber.
 * start(id) roda a missão neste processo (em segundo plano).
 */
export async function workerTick(
  db: Db,
  deps: {
    cfg: WorkerConfig;
    staleMs: number;
    running: () => number;
    isRunningHere: (id: string) => boolean;
    start: (id: string) => void;
    canSee?: (workspaceId: string | null) => Promise<boolean>;
  },
): Promise<{ started: string[]; skippedNoFiles: number }> {
  const { cfg } = deps;
  await recordWorker(db, { acceptsMissions: cfg.enabled, capacity: cfg.concurrency, running: deps.running() });
  const started: string[] = [];
  let skippedNoFiles = 0;
  if (!cfg.enabled) return { started, skippedNoFiles };
  let free = cfg.concurrency - deps.running();
  if (free <= 0) return { started, skippedNoFiles };
  const canSee = deps.canSee ?? ((w) => canSeeWorkspace(w));
  for (const c of await queueCandidates(db, deps.staleMs, free * 3)) {
    if (free <= 0) break;
    if (deps.isRunningHere(c.id)) continue;
    if (!(await canSee(c.workspaceId))) {
      skippedNoFiles++;
      continue;
    }
    deps.start(c.id);
    started.push(c.id);
    free--;
  }
  return { started, skippedNoFiles };
}
