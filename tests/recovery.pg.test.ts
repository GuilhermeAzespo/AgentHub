// Reconciliação no boot e watchdog contra um PostgreSQL real.
// Roda só com RECOVERY_TEST_DATABASE_URL apontando para um banco DESCARTÁVEL já
// migrado e com seed (os dados de teste são criados e apagados aqui).
//   RECOVERY_TEST_DATABASE_URL=postgresql://... npx vitest run tests/recovery.pg.test.ts
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { reconcileMissions } from "@/lib/recovery";

const url = process.env.RECOVERY_TEST_DATABASE_URL;
const d = url ? describe : describe.skip;

d("reconciliação com PostgreSQL", () => {
  // Criado só quando a suíte roda (sem a variável, nem instancia o cliente).
  let db: PrismaClient;
  const ids: string[] = [];
  let agentId = "";
  const old = new Date(Date.now() - 60 * 60_000);

  async function mission(data: Record<string, unknown>, tasks: { key: string; status: string; claimedBy?: string }[]) {
    const m = await db.mission.create({ data: { title: `rec-${Math.random()}`, objective: "teste de reconciliação", ...data } as never });
    ids.push(m.id);
    let order = 0;
    for (const t of tasks) {
      await db.task.create({ data: { missionId: m.id, key: t.key, title: t.key, description: "", acceptanceCriteria: "", assigneeId: agentId, status: t.status, attempts: 1, claimedBy: t.claimedBy ?? null, order: order++ } as never });
    }
    // updatedAt é @updatedAt: força o passado para simular "parada há 1 h".
    await db.$executeRaw`UPDATE "Mission" SET "updatedAt" = ${old} WHERE id = ${m.id}`;
    return m.id;
  }

  beforeAll(async () => {
    db = new PrismaClient({ datasources: { db: { url } } });
    agentId = (await db.agent.findFirstOrThrow()).id;
  });
  afterAll(async () => {
    await db.mission.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
  });

  it("reinício: 'executando' sem worker vira pausada com motivo; tarefas 'Fazendo' voltam para a fila", async () => {
    const id = await mission({ status: "RUNNING", heartbeatAt: old, runnerId: "morto:1", stage: "Kai executando T2" }, [
      { key: "T1", status: "DONE" },
      { key: "T2", status: "IN_PROGRESS", claimedBy: "morto:1" },
    ]);
    const live = await mission({ status: "RUNNING", heartbeatAt: new Date(), runnerId: "vivo:1" }, [{ key: "T1", status: "IN_PROGRESS", claimedBy: "vivo:1" }]);

    const rep = await reconcileMissions(db, { reason: "boot", isLocal: () => false });
    expect(rep.stalled).toBeGreaterThanOrEqual(1);

    const m = await db.mission.findUniqueOrThrow({ where: { id }, include: { tasks: true, events: true } });
    expect(m.status).toBe("PAUSED");
    expect(m.waitReason).toContain("servidor reiniciou");
    expect(m.waitReason).toContain("Kai executando T2");
    expect(m.runnerId).toBeNull();
    const t2 = m.tasks.find((t) => t.key === "T2")!;
    expect(t2.status).toBe("TODO");
    expect(t2.attempts).toBe(0);
    expect(m.events.some((e) => e.type === "MISSION_RECOVERED")).toBe(true);
    // Histórico preservado: T1 continua concluída.
    expect(m.tasks.find((t) => t.key === "T1")!.status).toBe("DONE");

    // Réplica viva não é tocada.
    expect((await db.mission.findUniqueOrThrow({ where: { id: live } })).status).toBe("RUNNING");
  });

  it("watchdog: sinal antigo vira 'travada' com o motivo; idempotente na segunda passada", async () => {
    const id = await mission({ status: "PLANNING", heartbeatAt: old }, []);
    await reconcileMissions(db, { reason: "watchdog", isLocal: () => false });
    const m = await db.mission.findUniqueOrThrow({ where: { id }, include: { events: true } });
    expect(m.status).toBe("PAUSED");
    expect(m.lastError).toContain("Travada");
    expect(m.events.filter((e) => e.type === "MISSION_STALLED")).toHaveLength(1);
    await reconcileMissions(db, { reason: "watchdog", isLocal: () => false });
    expect(await db.event.count({ where: { missionId: id, type: "MISSION_STALLED" } })).toBe(1);
  });

  it("missão do próprio processo (em memória) não é reclassificada", async () => {
    const id = await mission({ status: "RUNNING", heartbeatAt: old }, []);
    await reconcileMissions(db, { reason: "watchdog", isLocal: (x) => x === id });
    expect((await db.mission.findUniqueOrThrow({ where: { id } })).status).toBe("RUNNING");
  });

  it("encerrada com tarefa aberta e aprovação pendente: fecha com motivo, sem apagar", async () => {
    const id = await mission({ status: "FAILED" }, [
      { key: "T1", status: "TODO" },
      { key: "T2", status: "DONE" },
    ]);
    await db.approval.create({ data: { missionId: id, kind: "BLOCKED", title: "travou", reason: "x" } });
    const rep = await reconcileMissions(db, { reason: "boot", isLocal: () => false });
    expect(rep.tasksClosed).toBeGreaterThanOrEqual(1);
    expect(rep.approvalsClosed).toBeGreaterThanOrEqual(1);
    const m = await db.mission.findUniqueOrThrow({ where: { id }, include: { tasks: true, approvals: true } });
    expect(m.tasks.find((t) => t.key === "T1")!.status).toBe("CANCELLED");
    expect(m.tasks.find((t) => t.key === "T1")!.reviewNotes).toContain("reconciliação");
    expect(m.tasks).toHaveLength(2);
    expect(m.approvals[0].status).toBe("REJECTED");
  });

  it("'aguardando aprovação' sem pendência vira pausada pronta para retomar", async () => {
    const id = await mission({ status: "AWAITING_APPROVAL" }, []);
    await reconcileMissions(db, { reason: "boot", isLocal: () => false });
    const m = await db.mission.findUniqueOrThrow({ where: { id } });
    expect(m.status).toBe("PAUSED");
    expect(m.waitReason).toContain("Retome");
  });
});
