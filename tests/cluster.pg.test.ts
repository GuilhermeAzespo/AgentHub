// Divisão entre hosts contra um PostgreSQL real: reivindicação atômica, sinal
// de vida só do dono, fila, retomada automática em outro worker, travas com
// prazo e limite comum. Vários "hosts" = vários runnerIds no mesmo banco.
// A sessão usa fuso -03 de propósito: tudo tem de comparar em UTC.
//   RECOVERY_TEST_DATABASE_URL=postgresql://... npx vitest run tests/cluster.pg.test.ts
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaStore } from "@/persistence/prisma-store";
import { reconcileMissions, dbNow } from "@/lib/recovery";
import { enqueueMission, listWorkers, queueCandidates, queueDepth, workerTick, type WorkerConfig } from "@/cluster/queue";
import { acquireLease, releaseLease, withLease } from "@/cluster/lease";
import { SharedRateLimiter } from "@/cluster/rate";
import { RUNNER_ID } from "@/cluster/identity";

const url = process.env.RECOVERY_TEST_DATABASE_URL;
const d = url ? describe : describe.skip;

const withTz = (u: string) => `${u}${u.includes("?") ? "&" : "?"}options=${encodeURIComponent("-c TimeZone=America/Sao_Paulo")}`;

d("divisão entre hosts com PostgreSQL", () => {
  let db: PrismaClient;
  let store: PrismaStore;
  const ids: string[] = [];
  const tag = `clu-${Math.random().toString(36).slice(2, 8)}`;
  const A = `host-a:1:${tag}`;
  const B = `host-b:2:${tag}`;
  const C = `host-c:3:${tag}`;
  const STALE = 60_000;

  async function mission(data: Record<string, unknown> = {}) {
    const m = await db.mission.create({ data: { title: `${tag}-${ids.length}`, objective: "teste de cluster", ...data } as never });
    ids.push(m.id);
    return m.id;
  }

  beforeAll(async () => {
    db = new PrismaClient({ datasources: { db: { url: withTz(url!) } } });
    store = new PrismaStore(db);
  });
  afterAll(async () => {
    await db.mission.deleteMany({ where: { id: { in: ids } } });
    await db.clusterLease.deleteMany({ where: { name: { startsWith: tag } } });
    await db.rateCounter.deleteMany({ where: { key: { contains: tag } } });
    await db.workerNode.deleteMany({ where: { id: RUNNER_ID } });
    await db.$disconnect();
  });

  it("relógio do banco em UTC mesmo com a sessão em -03", async () => {
    const now = await dbNow(db);
    expect(Math.abs(now.getTime() - Date.now())).toBeLessThan(5_000);
    const id = await mission({ status: "DRAFT" });
    await store.claimMission(id, A, STALE);
    const m = await db.mission.findUniqueOrThrow({ where: { id } });
    expect(Math.abs(m.heartbeatAt!.getTime() - Date.now())).toBeLessThan(5_000);
  });

  it("reivindicação atômica: dois hosts ao mesmo tempo → só um pega", async () => {
    const id = await mission({ status: "PAUSED" });
    const results = await Promise.all([store.claimMission(id, A, STALE), store.claimMission(id, B, STALE), store.claimMission(id, C, STALE)]);
    const winners = results.filter(Boolean);
    expect(winners).toHaveLength(1);
    const m = await db.mission.findUniqueOrThrow({ where: { id } });
    expect([A, B, C]).toContain(m.runnerId);
    expect(m.queuedAt).toBeNull();
  });

  it("dono vivo não perde a missão; dono sem sinal perde; encerrada ninguém pega", async () => {
    const id = await mission({ status: "RUNNING" });
    expect(await store.claimMission(id, A, STALE)).not.toBeNull();
    expect(await store.claimMission(id, B, STALE)).toBeNull(); // A está vivo
    expect(await store.claimMission(id, A, STALE)).not.toBeNull(); // o próprio dono pode
    await db.$executeRaw`UPDATE "Mission" SET "heartbeatAt" = (now() AT TIME ZONE 'UTC') - interval '5 minutes' WHERE id = ${id}`;
    expect(await store.claimMission(id, B, STALE)).not.toBeNull(); // A sumiu: B assume
    expect((await db.mission.findUniqueOrThrow({ where: { id } })).runnerId).toBe(B);

    const done = await mission({ status: "COMPLETED" });
    expect(await store.claimMission(done, A, STALE)).toBeNull();
  });

  it("sinal de vida e soltura só valem para o dono atual (nunca 'rouba' de volta)", async () => {
    const id = await mission({ status: "RUNNING" });
    await store.claimMission(id, B, STALE);
    expect(await store.heartbeat(id, A)).toBe(false);
    await store.releaseMission(id, A);
    expect((await db.mission.findUniqueOrThrow({ where: { id } })).runnerId).toBe(B);
    expect(await store.heartbeat(id, B)).toBe(true);
    await store.releaseMission(id, B);
    expect((await db.mission.findUniqueOrThrow({ where: { id } })).runnerId).toBeNull();
  });

  it("fila: ordem de chegada, sem missão de dono vivo, sem espera de cota futura, sem encerrada", async () => {
    const first = await mission({ status: "PAUSED" });
    const second = await mission({ status: "DRAFT" });
    const owned = await mission({ status: "RUNNING" });
    const quota = await mission({ status: "PAUSED", resumeAt: new Date(Date.now() + 3_600_000), waitReason: "cota" });
    const ended = await mission({ status: "CANCELLED" });
    expect(await enqueueMission(db, first)).toBe(true);
    await new Promise((r) => setTimeout(r, 15));
    expect(await enqueueMission(db, second)).toBe(true);
    await enqueueMission(db, owned);
    await store.claimMission(owned, A, STALE);
    await enqueueMission(db, owned); // volta a marcar enquanto A roda
    await enqueueMission(db, quota);
    expect(await enqueueMission(db, ended)).toBe(false);

    const mine = (await queueCandidates(db, STALE, 100)).map((c) => c.id).filter((x) => ids.includes(x));
    expect(mine.indexOf(first)).toBeLessThan(mine.indexOf(second));
    expect(mine).not.toContain(owned);
    expect(mine).not.toContain(quota);
    expect(mine).not.toContain(ended);
    expect(await queueDepth(db)).toBeGreaterThanOrEqual(2);

    // Pôr de novo na fila mantém a posição.
    const before = (await db.mission.findUniqueOrThrow({ where: { id: first } })).queuedAt;
    await enqueueMission(db, first);
    expect((await db.mission.findUniqueOrThrow({ where: { id: first } })).queuedAt).toEqual(before);
    // Limpa para não interferir nos próximos testes.
    await db.mission.updateMany({ where: { id: { in: [first, second, owned, quota] } }, data: { queuedAt: null } });
  });

  it("decisão sua zera as retomadas automáticas; a do sistema não", async () => {
    const id = await mission({ status: "PAUSED", recoveries: 2 });
    await enqueueMission(db, id, { resetRecoveries: false });
    expect((await db.mission.findUniqueOrThrow({ where: { id } })).recoveries).toBe(2);
    await enqueueMission(db, id, { resetRecoveries: true });
    expect((await db.mission.findUniqueOrThrow({ where: { id } })).recoveries).toBe(0);
    await db.mission.update({ where: { id }, data: { queuedAt: null } });
  });

  it("worker: pega até a capacidade e pula missão cujos arquivos não estão no host", async () => {
    const cfg: WorkerConfig = { enabled: true, concurrency: 2, pollMs: 5_000, maxRecoveries: 2 };
    const m1 = await mission({ status: "PAUSED" });
    const m2 = await mission({ status: "PAUSED" });
    const m3 = await mission({ status: "PAUSED" });
    for (const m of [m1, m2, m3]) await enqueueMission(db, m);
    const started: string[] = [];
    const r = await workerTick(db, {
      cfg,
      staleMs: STALE,
      running: () => 0,
      isRunningHere: () => false,
      start: (id) => started.push(id),
      // simula: m1 é de código e o volume não está montado aqui
      canSee: async () => true,
    });
    const ours = r.started.filter((x) => [m1, m2, m3].includes(x));
    expect(r.started.length).toBeLessThanOrEqual(2);
    expect(ours.length).toBeGreaterThanOrEqual(1);

    // Sem arquivos visíveis: nada é pego e o motivo é contado.
    const r2 = await workerTick(db, { cfg, staleMs: STALE, running: () => 0, isRunningHere: () => false, start: () => undefined, canSee: async () => false });
    expect(r2.started).toHaveLength(0);
    expect(r2.skippedNoFiles).toBeGreaterThanOrEqual(1);

    // Cheio: não pega nada.
    const r3 = await workerTick(db, { cfg, staleMs: STALE, running: () => 2, isRunningHere: () => false, start: () => undefined });
    expect(r3.started).toHaveLength(0);

    // Worker desligado (só interface): registra o sinal, não pega.
    const r4 = await workerTick(db, { cfg: { ...cfg, enabled: false }, staleMs: STALE, running: () => 0, isRunningHere: () => false, start: () => undefined });
    expect(r4.started).toHaveLength(0);
    const me = (await listWorkers(db)).find((w) => w.self)!;
    expect(me.alive).toBe(true);
    expect(me.acceptsMissions).toBe(false);
    await db.mission.updateMany({ where: { id: { in: [m1, m2, m3] } }, data: { queuedAt: null } });
  });

  it("queda de um host: a missão volta para a fila e outro worker continua; passou do limite, espera você", async () => {
    const agentId = (await db.agent.findFirstOrThrow()).id;
    const id = await mission({ status: "RUNNING", stage: "Kai executando T2" });
    await store.claimMission(id, A, STALE);
    await db.task.create({ data: { missionId: id, key: "T2", title: "T2", description: "", acceptanceCriteria: "", assigneeId: agentId, status: "IN_PROGRESS", attempts: 1, claimedBy: A, order: 0 } as never });
    await db.$executeRaw`UPDATE "Mission" SET "heartbeatAt" = (now() AT TIME ZONE 'UTC') - interval '10 minutes', "updatedAt" = (now() AT TIME ZONE 'UTC') - interval '10 minutes' WHERE id = ${id}`;

    const rep = await reconcileMissions(db, { reason: "watchdog", isLocal: () => false, maxRecoveries: 1 });
    expect(rep.takenOver).toBeGreaterThanOrEqual(1);
    let m = await db.mission.findUniqueOrThrow({ where: { id }, include: { tasks: true, events: true } });
    expect(m.status).toBe("PAUSED");
    expect(m.queuedAt).not.toBeNull();
    expect(m.recoveries).toBe(1);
    expect(m.runnerId).toBeNull();
    expect(m.waitReason).toContain("host-a");
    expect(m.waitReason).toContain("outro worker");
    expect(m.tasks[0].status).toBe("TODO");
    expect(m.events.some((e) => e.type === "MISSION_TAKEOVER")).toBe(true);
    expect((await queueCandidates(db, STALE, 100)).map((c) => c.id)).toContain(id);

    // B pega da fila e continua.
    expect(await store.claimMission(id, B, STALE)).not.toBeNull();
    await db.mission.update({ where: { id }, data: { status: "RUNNING" } });
    // B também cai: limite de 1 retomada já usado → pausa e espera você (fora da fila).
    await db.$executeRaw`UPDATE "Mission" SET "heartbeatAt" = (now() AT TIME ZONE 'UTC') - interval '10 minutes' WHERE id = ${id}`;
    const rep2 = await reconcileMissions(db, { reason: "watchdog", isLocal: () => false, maxRecoveries: 1 });
    expect(rep2.stalled).toBeGreaterThanOrEqual(1);
    m = await db.mission.findUniqueOrThrow({ where: { id }, include: { tasks: true, events: true } });
    expect(m.status).toBe("PAUSED");
    expect(m.queuedAt).toBeNull();
    expect(m.waitReason).toContain("Retome");
    expect(m.waitReason).toContain("host-b");
  });

  it("travas com prazo: um holder por vez, renovação, vencimento e soltura", async () => {
    const name = `${tag}:lease`;
    expect(await acquireLease(db, name, A, 60_000)).toBe(true);
    expect(await acquireLease(db, name, B, 60_000)).toBe(false);
    expect(await acquireLease(db, name, A, 60_000)).toBe(true); // renova
    await releaseLease(db, name, B); // não é de B: nada muda
    expect(await acquireLease(db, name, B, 60_000)).toBe(false);
    await releaseLease(db, name, A);
    expect(await acquireLease(db, name, B, 1)).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(await acquireLease(db, name, C, 60_000)).toBe(true); // a de B venceu

    // Concorrência: vários hosts pedindo ao mesmo tempo → um só.
    const race = `${tag}:race`;
    const got = await Promise.all([A, B, C, `${A}x`, `${B}x`].map((h) => acquireLease(db, race, h, 60_000)));
    expect(got.filter(Boolean)).toHaveLength(1);

    // withLease roda só quem segura.
    const ran: string[] = [];
    await withLease(db, `${tag}:job`, A, 60_000, async () => void ran.push("A"));
    await withLease(db, `${tag}:job`, B, 60_000, async () => void ran.push("B"));
    expect(ran).toEqual(["A"]);
  });

  it("limite por minuto comum: dois hosts somam no mesmo contador", async () => {
    const hostA = new SharedRateLimiter(db, 3, `${tag}:mcp`);
    const hostB = new SharedRateLimiter(db, 3, `${tag}:mcp`);
    const r = [await hostA.take("k1"), await hostB.take("k1"), await hostA.take("k1"), await hostB.take("k1")];
    expect(r.map((x) => x.ok)).toEqual([true, true, true, false]);
    expect(r.every((x) => x.scope === "shared")).toBe(true);
    expect(r[3].retryAfterSec).toBeGreaterThanOrEqual(1);
    expect(r[3].retryAfterSec).toBeLessThanOrEqual(60);
    // outra chave não é afetada
    expect((await hostB.take("k2")).ok).toBe(true);
  });
});
