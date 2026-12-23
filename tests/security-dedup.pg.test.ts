// Deduplicação, "visto de novo", supressão de falso positivo e avisos contra um
// PostgreSQL real. Roda só com RECOVERY_TEST_DATABASE_URL apontando para um banco
// DESCARTÁVEL já migrado (os dados de teste são criados e apagados aqui).
//   RECOVERY_TEST_DATABASE_URL=postgresql://... npx vitest run tests/security-dedup.pg.test.ts
import { PrismaClient, type SecurityScan } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dedupeFindings } from "@/security/dedupe";
import { PrismaSecurity } from "@/security/service";
import type { RawFinding } from "@/security/types";

const url = process.env.RECOVERY_TEST_DATABASE_URL;
const d = url ? describe : describe.skip;

const raw = (o: Partial<RawFinding> = {}): RawFinding => ({
  tool: "agenthub-sast",
  ruleId: "sql-concat",
  title: "SQL montado por concatenação",
  description: "d",
  category: "injeção",
  severity: "HIGH",
  cwe: "CWE-89",
  location: "src/db.ts:10",
  evidence: "query('SELECT ' + x)",
  impact: "i",
  recommendation: "Use parâmetros.",
  fpKey: "select-concat",
  ...o,
});

d("segurança com PostgreSQL: deduplicação e supressão", () => {
  let db: PrismaClient;
  let svc: PrismaSecurity;
  let repoId = "";
  const scan = async (): Promise<SecurityScan> => svc.createScan({ kind: "MANUAL", trigger: "teste", repositoryId: repoId, isSimulated: true, profile: "code", phases: ["code"] });
  const upsert = (s: SecurityScan, list: RawFinding[]) => (svc as unknown as { upsertFindings(s: SecurityScan, r: RawFinding[]): Promise<Set<string>> }).upsertFindings(s, list);

  beforeAll(async () => {
    db = new PrismaClient({ datasources: { db: { url } } });
    svc = new PrismaSecurity(db, {} as never);
    repoId = (await db.repository.create({ data: { kind: "NEW_PROJECT", name: `dedup-${Date.now()}`, commands: [] } })).id;
  });
  afterAll(async () => {
    await db.securityAlert.deleteMany({ where: { repositoryId: repoId } });
    await db.securityFinding.deleteMany({ where: { repositoryId: repoId } });
    await db.securityScan.deleteMany({ where: { repositoryId: repoId } });
    await db.repository.delete({ where: { id: repoId } });
    await db.$disconnect();
  });

  it("checagem repetida: o mesmo achado é atualizado (visto de novo), nunca duplicado", async () => {
    for (let i = 0; i < 3; i++) {
      const s = await scan();
      // a linha muda entre execuções; o conteúdo, não
      await upsert(s, [raw({ location: `src/db.ts:${10 + i}` }), raw({ location: `src/db.ts:${10 + i}` })]);
      await svc.finishScan(s.id);
    }
    const list = await db.securityFinding.findMany({ where: { repositoryId: repoId, ruleId: "sql-concat" } });
    expect(list).toHaveLength(1);
    expect(list[0].seenCount).toBe(3);
    expect(list[0].lastSeenAt).not.toBeNull();
    // um aviso só para a falha, com o contador
    const alerts = await db.securityAlert.findMany({ where: { repositoryId: repoId, kind: "NEW_FINDING" } });
    expect(alerts).toHaveLength(1);
    expect(alerts[0].seenCount).toBe(3);
  });

  it("falso positivo marcado vira supressão: a próxima checagem já registra como FP justificado", async () => {
    const f = await db.securityFinding.findFirstOrThrow({ where: { repositoryId: repoId, ruleId: "sql-concat" } });
    await svc.markFalsePositive(f.id, { by: "usuario@teste.local", justification: "Consulta montada com constantes internas, sem entrada do usuário." });
    const sup = await db.securitySuppression.findFirstOrThrow({ where: { repositoryId: repoId, fingerprint: f.fingerprint } });
    expect(sup.source).toBe("usuario");
    expect(sup.validUntil.getTime()).toBeGreaterThan(Date.now() + 100 * 86_400_000);
    const s = await scan();
    await upsert(s, [raw()]);
    const again = await db.securityFinding.findUniqueOrThrow({ where: { id: f.id } });
    expect(again.status).toBe("FALSE_POSITIVE");
    expect(again.suppressionId).toBe(sup.id);
    // aviso do achado foi encerrado; não bloqueia
    const v = await svc.finishScan(s.id);
    expect(v.blocking).toHaveLength(0);
  });

  it("supressão vencida: a ocorrência volta a contar (e a bloquear)", async () => {
    await db.securitySuppression.updateMany({ where: { repositoryId: repoId }, data: { validUntil: new Date(Date.now() - 1000) } });
    const s = await scan();
    await upsert(s, [raw()]);
    const f = await db.securityFinding.findFirstOrThrow({ where: { repositoryId: repoId, ruleId: "sql-concat" } });
    expect(f.status).toBe("OPEN");
    expect(f.suppressionId).toBeNull();
    const v = await svc.finishScan(s.id);
    expect(v.blocking.map((b) => b.id)).toContain(f.id);
  });

  it("regra de contexto: o achado entra como falso positivo justificado, sem bloquear", async () => {
    const s = await scan();
    await upsert(s, [raw({ ruleId: "ctx-rule", fpKey: "ctx", contextFalsePositive: "Bia (regra de contexto): definição de padrão do scanner." })]);
    const f = await db.securityFinding.findFirstOrThrow({ where: { repositoryId: repoId, ruleId: "ctx-rule" } });
    expect(f.status).toBe("FALSE_POSITIVE");
    expect(f.triageNote).toMatch(/regra de contexto/);
  });

  it("reconciliação: duplicados antigos do Rex são mesclados e os avisos repetidos encerrados (idempotente)", async () => {
    const s = await scan();
    const base = { repositoryId: repoId, scanId: s.id, tool: "rex", ruleId: "rex", category: "acesso", cwe: "CWE-639", severity: "HIGH" as const, description: "", evidence: "", impact: "", recommendation: "", isSimulated: true };
    const a = await db.securityFinding.create({ data: { ...base, title: "IDOR em faturas", location: "GET /api/invoices/1", fingerprint: "antigo-a" } });
    const b = await db.securityFinding.create({ data: { ...base, title: "Acesso a fatura de outro cliente", location: "GET /api/invoices/2", fingerprint: "antigo-b" } });
    for (const f of [a, b]) await db.securityAlert.create({ data: { dedupeKey: `t-${f.id}`, kind: "NEW_FINDING", severity: "HIGH", title: `Alto: ${f.title}`, body: "", repositoryId: repoId, findingId: f.id } });
    const r1 = await dedupeFindings(db);
    expect(r1.merged).toBeGreaterThanOrEqual(1);
    const rows = await db.securityFinding.findMany({ where: { id: { in: [a.id, b.id] } } });
    expect(rows.filter((x) => x.status === "DUPLICATE")).toHaveLength(1);
    const keeper = rows.find((x) => x.status !== "DUPLICATE")!;
    expect(keeper.seenCount).toBe(2);
    expect(rows.find((x) => x.status === "DUPLICATE")!.duplicateOfId).toBe(keeper.id);
    const open = await db.securityAlert.findMany({ where: { findingId: { in: [a.id, b.id] }, acknowledgedAt: null } });
    expect(open).toHaveLength(1);
    expect(open[0].findingId).toBe(keeper.id);
    const r2 = await dedupeFindings(db);
    expect(r2.merged).toBe(0);
  });
});
