// Separação de alvo real do projeto de exemplo contra um PostgreSQL real.
// Roda só com RECOVERY_TEST_DATABASE_URL apontando para um banco DESCARTÁVEL já migrado.
//   RECOVERY_TEST_DATABASE_URL=postgresql://... npx vitest run tests/target-isolation.pg.test.ts
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isolateDemoTargets } from "@/security/isolation";
import { SecurityTargets } from "@/security/targets";

const url = process.env.RECOVERY_TEST_DATABASE_URL;
const d = url ? describe : describe.skip;
const HOST = "financas.azespoteste.com.br";

d("simulação isolada com PostgreSQL: alvo real sai do projeto de exemplo", () => {
  let db: PrismaClient;
  let demoId = "";
  let realId = "";
  let demoTargetId = "";
  let scanId = "";
  const repos: string[] = [];

  beforeAll(async () => {
    db = new PrismaClient({ datasources: { db: { url } } });
    const demo = await db.repository.create({ data: { kind: "NEW_PROJECT", name: `Exemplo teste ${Date.now()}`, commands: [], isDemo: true } });
    demoId = demo.id;
    repos.push(demo.id);
    const base = { kind: "FQDN" as const, protocol: "https", port: 443, basePath: "/", environment: "PRODUCTION" as const, createdBy: "teste", authorizedBy: "Dono", authorizedAt: new Date(), authorizationExpiresAt: new Date(Date.now() + 30 * 86_400_000) };
    demoTargetId = (await db.securityTarget.create({ data: { ...base, repositoryId: demo.id, url: "https://app.exemplo.test/", value: "app.exemplo.test", host: "app.exemplo.test", isDemo: true, createdAt: new Date(Date.now() - 60_000) } })).id;
    realId = (await db.securityTarget.create({ data: { ...base, repositoryId: demo.id, url: `https://${HOST}/`, value: HOST, host: HOST, isDemo: true } })).id;
    await db.securitySchedule.create({ data: { repositoryId: demo.id, frequency: "WEEKLY", hour: 4, minute: 0, weekday: 0, nextRunAt: new Date(), targetId: realId, lastRunAt: new Date(Date.now() - 86_400_000) } });
    scanId = (await db.securityScan.create({ data: { kind: "MANUAL", trigger: "manual", repositoryId: demo.id, targetId: realId, isSimulated: true } })).id;
    await db.securityFinding.create({ data: { repositoryId: demo.id, scanId, targetId: realId, targetHost: HOST, tool: "agenthub-dast", ruleId: "hsts", title: "HSTS ausente (simulado)", description: "", category: "tls", severity: "HIGH", location: `GET https://${HOST}/`, evidence: "", impact: "", recommendation: "", fingerprint: `iso-${Date.now()}`, isSimulated: true } });
  });
  afterAll(async () => {
    const all = await db.repository.findMany({ where: { OR: [{ id: { in: repos } }, { name: "Finanças (Azespoteste)" }] }, select: { id: true } });
    const ids = all.map((r) => r.id);
    await db.securityAlert.deleteMany({ where: { repositoryId: { in: ids } } });
    await db.securityFinding.deleteMany({ where: { repositoryId: { in: ids } } });
    await db.securityScan.deleteMany({ where: { repositoryId: { in: ids } } });
    await db.repository.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
  });

  it("move alvo, agenda, execução e achado; descarta o achado simulado; o exemplo fica só com app.exemplo.test", async () => {
    const r = await isolateDemoTargets(db);
    const m = r.moved.find((x) => x.host === HOST);
    expect(m).toBeTruthy();
    expect(m!.to).toBe("Finanças (Azespoteste)");
    const target = await db.securityTarget.findUniqueOrThrow({ where: { id: realId }, include: { repository: { include: { company: true } }, audits: true } });
    repos.push(target.repositoryId!);
    expect(target.repository?.name).toBe("Finanças (Azespoteste)");
    expect(target.repository?.company?.name).toBe("Azespoteste");
    expect(target.repository?.isDemo).toBe(false);
    expect(target.isDemo).toBe(false);
    expect(target.audits.some((a) => a.action === "migrated")).toBe(true);
    const sched = await db.securitySchedule.findFirstOrThrow({ where: { targetId: realId } });
    expect(sched.repositoryId).toBe(target.repositoryId);
    expect(sched.lastRunAt).not.toBeNull(); // histórico preservado
    expect((await db.securityScan.findUniqueOrThrow({ where: { id: scanId } })).repositoryId).toBe(target.repositoryId);
    const f = await db.securityFinding.findFirstOrThrow({ where: { targetId: realId } });
    expect(f.repositoryId).toBe(target.repositoryId);
    expect(f.status).toBe("FALSE_POSITIVE");
    expect(f.triageNote).toMatch(/modo simulação para um alvo real/);
    const left = await db.securityTarget.findMany({ where: { repositoryId: demoId } });
    expect(left.map((t) => t.host)).toEqual(["app.exemplo.test"]);
    // o exemplo ganha as agendas padrão apontando para o alvo de exemplo
    const demoScheds = await db.securitySchedule.findMany({ where: { repositoryId: demoId } });
    expect(demoScheds.length).toBeGreaterThan(0);
    expect(demoScheds.every((s) => s.targetId === demoTargetId)).toBe(true);
  });

  it("idempotente: rodar de novo não move nada", async () => {
    const r = await isolateDemoTargets(db);
    expect(r.moved.filter((x) => x.host === HOST)).toHaveLength(0);
  });

  it("cadastro: o projeto de exemplo recusa alvo real", async () => {
    const t = new SecurityTargets(db);
    await expect(t.create({ repositoryId: demoId, kind: "FQDN", value: "sistema.empresa-real.com.br", environment: "PRODUCTION" }, { email: "x@teste.local", isAdmin: true })).rejects.toThrow(/só aceita alvos de exemplo/);
  });
});
