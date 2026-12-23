// Resultado honesto sem IA contra um PostgreSQL real: Rex/Bia sem cota fecham
// "com ressalvas" (nunca "aprovado"), triagem determinística, fila agendada no
// reset do provedor, decisão do usuário registrada e PDF versionado.
//   RECOVERY_TEST_DATABASE_URL=postgresql://... npx vitest run tests/security-ai.pg.test.ts
import { PrismaClient, type SecurityScan } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readAnalysis } from "@/security/ai-status";
import { buildReportData } from "@/security/report-data";
import { PrismaSecurity } from "@/security/service";
import { QuotaExhaustedError } from "@/providers/types";
import type { RawFinding } from "@/security/types";

const url = process.env.RECOVERY_TEST_DATABASE_URL;
const d = url ? describe : describe.skip;

const raw = (o: Partial<RawFinding> = {}): RawFinding => ({
  tool: "agenthub-sast",
  ruleId: "hdr",
  title: "Header de segurança ausente",
  description: "d",
  category: "headers",
  severity: "MEDIUM",
  cwe: null,
  location: "next.config.js:1",
  evidence: "sem CSP",
  impact: "i",
  recommendation: "",
  fpKey: "hdr",
  ...o,
});

d("segurança com PostgreSQL: análise de IA pendente", () => {
  let db: PrismaClient;
  let svc: PrismaSecurity;
  let repoId = "";
  const scan = async (): Promise<SecurityScan> =>
    svc.createScan({
      kind: "MANUAL",
      trigger: "teste",
      repositoryId: repoId,
      isSimulated: false,
      profile: "code",
      phases: ["code", "red_team", "triage", "report"],
    });
  const upsert = (s: SecurityScan, list: RawFinding[]) =>
    (
      svc as unknown as {
        upsertFindings(s: SecurityScan, r: RawFinding[]): Promise<Set<string>>;
      }
    ).upsertFindings(s, list);
  const owners = { kai: null, otto: null };
  const quotaErr = () =>
    new QuotaExhaustedError(
      "Provedores gratuitos sem resposta: Gemini: cota diária esgotada; OpenRouter: cota diária esgotada; Groq: falha de dns até o provedor.",
      new Date(Date.now() + 9 * 3_600_000),
    );

  beforeAll(async () => {
    db = new PrismaClient({ datasources: { db: { url } } });
    svc = new PrismaSecurity(db, {} as never);
    repoId = (
      await db.repository.create({
        data: { kind: "NEW_PROJECT", name: `ai-${Date.now()}`, commands: [] },
      })
    ).id;
  });
  afterAll(async () => {
    const scans = await db.securityScan.findMany({
      where: { repositoryId: repoId },
      select: { id: true },
    });
    await db.event.deleteMany({
      where: {
        type: { startsWith: "SECURITY_AI" },
        summary: { contains: "teste-ai@" },
      },
    });
    await db.securityReport.deleteMany({
      where: { scanId: { in: scans.map((s) => s.id) } },
    });
    await db.securityAlert.deleteMany({ where: { repositoryId: repoId } });
    await db.securityFinding.deleteMany({ where: { repositoryId: repoId } });
    await db.securityScan.deleteMany({ where: { repositoryId: repoId } });
    await db.repository.delete({ where: { id: repoId } });
    await db.$disconnect();
  });

  it("sem cota: PASSED das ferramentas vira 'com ressalvas', triagem determinística, retry no reset; reanálise gera PDF v2", async () => {
    const s = await scan();
    await upsert(s, [
      raw(),
      raw({
        location: "app/layout.tsx:3",
        fpKey: "hdr2",
        title: "Header de segurança ausente",
      }),
    ]);
    await svc.setPhase(s.id, "code", "done");
    const e = quotaErr();
    await svc.noteAiFailure(s.id, e);
    await svc.recordRedTeam({
      scanId: s.id,
      result: null,
      note: `Rex não concluiu: ${e.message}`,
      rexId: null,
    });
    await svc.setPhase(s.id, "red_team", "error", e.message);
    await svc.applyTriage({
      scanId: s.id,
      result: null,
      note: e.message,
      biaId: null,
      owners,
    });
    const v = await svc.finishScan(s.id);

    const row = await db.securityScan.findUniqueOrThrow({
      where: { id: s.id },
    });
    expect(row.status).toBe("PASSED"); // ferramentas: sem crítico/alto
    expect(row.aiStatus).toBe("pending"); // mas NÃO é aprovação
    expect(v.aiPending).toMatch(/Análise de IA pendente/);
    expect(row.summary).toMatch(/NÃO é uma aprovação/);
    expect(row.summary).not.toMatch(/liberou a entrega/);
    const a = readAnalysis(row.aiAnalysis);
    expect(a).toMatchObject({
      cause: "quota",
      rex: { status: "pending" },
      bia: { status: "pending" },
    });
    expect(a.plan?.groups[0]).toMatchObject({ count: 2, owner: "otto" });
    // retry nunca antes do reset informado
    expect(row.aiNextRetryAt!.getTime()).toBeGreaterThanOrEqual(
      e.retryAt!.getTime(),
    );
    expect(a.retrySource).toBe("provider");
    // achados: dono/prazo/recomendação padrão, sem confirmar nem descartar
    const fs = await db.securityFinding.findMany({
      where: { repositoryId: repoId },
    });
    expect(
      fs.every(
        (f) =>
          !f.triaged &&
          f.status === "OPEN" &&
          f.dueAt &&
          f.recommendation &&
          f.retestCriteria,
      ),
    ).toBe(true);
    expect(JSON.stringify(fs[0].history)).toMatch(/Triagem determinística/);
    expect(
      await db.securityAlert.count({
        where: { scanId: s.id, kind: "AI_PENDING" },
      }),
    ).toBe(1);

    const r1 = await svc.generateReport(s.id, "teste");
    expect(r1).toMatchObject({ version: 1, aiStatus: "pending" });
    const data = await buildReportData(db, s.id);
    expect(data.statusTitle).toBe(
      "CONCLUÍDO COM RESSALVAS — ANÁLISE DE IA PENDENTE",
    );
    expect(data.aiNotice).toMatch(/Rex \(Red Team\) não rodou/);
    expect(data.summary[0]).toMatch(/Análise de IA pendente/);
    expect(data.verdict).not.toMatch(/^Liberado/);

    // Reanálise com a cota de volta: Rex e Bia concluem; data original preservada.
    const finishedAt = row.finishedAt!;
    await svc.recordRedTeam({
      scanId: s.id,
      result: { summary: "ok", findings: [], retest: [] },
      rexId: null,
    });
    const items = await svc.untriaged(s.id);
    await svc.applyTriage({
      scanId: s.id,
      result: {
        summary: "parecer",
        decisions: items.map((i) => ({
          id: i.id,
          verdict: "confirmed" as const,
          severity: "MEDIUM" as const,
          cwe: null,
          justification: "ok",
          recommendation: "Adicionar CSP.",
          owner: "otto" as const,
          dueDays: 14,
          retest: "",
        })),
      },
      biaId: null,
      owners,
    });
    await svc.finishScan(s.id, { reanalysis: true });
    const after = await db.securityScan.findUniqueOrThrow({
      where: { id: s.id },
    });
    expect(after.aiStatus).toBe("done");
    expect(after.aiNextRetryAt).toBeNull();
    expect(after.finishedAt!.getTime()).toBe(finishedAt.getTime());
    const tools = after.tools as { name: string }[];
    expect(tools.filter((t) => t.name === "Rex (red team)")).toHaveLength(1); // substituído, não duplicado
    const r2 = await svc.generateReport(s.id, "teste");
    expect(r2).toMatchObject({ version: 2, aiStatus: "done" });
    expect(r2.fileName).toMatch(/-v2\.pdf$/);
    expect(await db.securityReport.count({ where: { scanId: s.id } })).toBe(2); // v1 fica no histórico
    expect((await buildReportData(db, s.id)).statusTitle).toBe("LIBERADO");
  });

  it("crítico/alto determinístico continua bloqueando sem IA", async () => {
    const s = await scan();
    await upsert(s, [
      raw({
        ruleId: "secret",
        title: "Segredo no código",
        category: "segredo",
        severity: "CRITICAL",
        location: "src/k.ts:1",
        fpKey: "k",
      }),
    ]);
    await svc.noteAiFailure(s.id, quotaErr());
    await svc.recordRedTeam({
      scanId: s.id,
      result: null,
      note: "sem cota",
      rexId: null,
    });
    await svc.applyTriage({
      scanId: s.id,
      result: null,
      note: "sem cota",
      biaId: null,
      owners,
    });
    const v = await svc.finishScan(s.id);
    const row = await db.securityScan.findUniqueOrThrow({
      where: { id: s.id },
    });
    expect(row.status).toBe("BLOCKED");
    expect(row.aiStatus).toBe("pending");
    expect(v.blocking).toHaveLength(1);
    expect((await buildReportData(db, s.id)).statusTitle).toBe(
      "BLOQUEADO — ANÁLISE DE IA PENDENTE",
    );
  });

  it("decisões: pedir pago só registra (nada liga/gasta); 'só determinístico' fica registrado e não vira aprovado", async () => {
    // o crítico do teste anterior é do mesmo projeto: corrigido aqui para isolar este caso
    await db.securityFinding.updateMany({
      where: { repositoryId: repoId, ruleId: "secret" },
      data: { status: "FIXED" },
    });
    const s = await scan();
    await upsert(s, [
      raw({
        ruleId: "x",
        fpKey: "x",
        location: "x.ts:1",
        title: "Outro header",
      }),
    ]);
    await svc.noteAiFailure(s.id, quotaErr());
    await svc.recordRedTeam({
      scanId: s.id,
      result: null,
      note: "sem cota",
      rexId: null,
    });
    await svc.applyTriage({
      scanId: s.id,
      result: null,
      note: "sem cota",
      biaId: null,
      owners,
    });
    await svc.finishScan(s.id);

    const paid = await svc.decideAi(
      s.id,
      "paid_requested",
      "teste-ai@exemplo.test",
      null,
    );
    expect(paid.status).toBe("pending");
    const ev = await db.event.findFirst({
      where: {
        type: "SECURITY_AI_DECISION",
        summary: { contains: "teste-ai@" },
      },
      orderBy: { createdAt: "desc" },
    });
    expect(ev?.summary).toMatch(/nada foi gasto/);

    const det = await svc.decideAi(
      s.id,
      "deterministic",
      "teste-ai@exemplo.test",
      "sem cota hoje",
    );
    expect(det).toMatchObject({ status: "deterministic", nextRetryAt: null });
    const row = await db.securityScan.findUniqueOrThrow({
      where: { id: s.id },
    });
    expect(row.aiStatus).toBe("deterministic");
    expect(row.aiNextRetryAt).toBeNull();
    expect(readAnalysis(row.aiAnalysis).decision).toMatchObject({
      kind: "deterministic",
      by: "teste-ai@exemplo.test",
      note: "sem cota hoje",
    });
    const data = await buildReportData(db, s.id);
    expect(data.statusTitle).toBe("CONCLUÍDO SÓ COM ANÁLISE DETERMINÍSTICA");
    expect(data.aiNotice).toMatch(
      /teste-ai@exemplo.test decidiu seguir só com a análise determinística/,
    );
    await expect(
      svc.decideAi(s.id, "deterministic", "teste-ai@exemplo.test"),
    ).rejects.toThrow(/Não há análise de IA pendente/);
  });
});
