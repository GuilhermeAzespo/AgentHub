// Simulação isolada (servidor): o projeto de exemplo só tem alvo de exemplo.
// Um alvo REAL cadastrado no projeto de exemplo (ex.: financas.azespo.com.br) vai
// para um projeto novo dele, com a empresa, levando junto o histórico: agendas,
// execuções, achados dinâmicos, avisos, resoluções de DNS e auditoria (que seguem
// o alvo). Achados "simulados" atribuídos a um alvo real são descartados com
// justificativa (não vieram de teste real). Idempotente: rodar de novo não muda nada.
import type { PrismaClient, Prisma } from "@prisma/client";
import { DEFAULT_SCHEDULES, nextRunAt } from "./schedule";
import { isReservedHost, projectNameForHost } from "./target";

const hist = (h: Prisma.JsonValue) => (Array.isArray(h) ? h : []);

export interface IsolationReport {
  moved: { host: string; from: string; to: string; schedules: number; scans: number; findings: number; discarded: number }[];
}

export async function isolateDemoTargets(db: PrismaClient, now = new Date()): Promise<IsolationReport> {
  const out: IsolationReport = { moved: [] };
  const demos = await db.repository.findMany({ where: { isDemo: true }, include: { securityTargets: true } });
  for (const demo of demos) {
    for (const t of demo.securityTargets.filter((x) => !isReservedHost(x.host))) {
      const names = projectNameForHost(t.host);
      const company = await db.company.upsert({ where: { name: names.company }, create: { name: names.company }, update: {} });
      const repo =
        (await db.repository.findFirst({ where: { name: names.project, kind: "NEW_PROJECT", isDemo: false } })) ??
        (await db.repository.create({
          data: { kind: "NEW_PROJECT", name: names.project, description: `Projeto do alvo ${t.host}, separado do projeto de exemplo (simulação).`, commands: [], companyId: company.id },
        }));
      if (!repo.companyId) await db.repository.update({ where: { id: repo.id }, data: { companyId: company.id } });
      const clash = await db.securityTarget.findUnique({ where: { repositoryId_url: { repositoryId: repo.id, url: t.url } } });
      if (clash) continue; // já existe lá (cadastro manual): não mexe nos dois

      await db.$transaction(async (tx) => {
        await tx.securityTarget.update({ where: { id: t.id }, data: { repositoryId: repo.id, isDemo: false } });
        // Agendas que apontavam para o alvo vão junto (com última execução e próxima data).
        let schedules = 0;
        for (const s of await tx.securitySchedule.findMany({ where: { repositoryId: demo.id, targetId: t.id } })) {
          const taken = await tx.securitySchedule.findUnique({ where: { repositoryId_frequency: { repositoryId: repo.id, frequency: s.frequency } } });
          if (taken) {
            if (!taken.targetId) await tx.securitySchedule.update({ where: { id: taken.id }, data: { targetId: t.id } });
            await tx.securitySchedule.update({ where: { id: s.id }, data: { targetId: null } });
          } else {
            await tx.securitySchedule.update({ where: { id: s.id }, data: { repositoryId: repo.id } });
            schedules++;
          }
        }
        // Execuções no alvo e o que é do alvo (achados dinâmicos, avisos).
        const scans = await tx.securityScan.findMany({ where: { repositoryId: demo.id, targetId: t.id, workspaceId: null }, select: { id: true } });
        const scanIds = scans.map((s) => s.id);
        if (scanIds.length) await tx.securityScan.updateMany({ where: { id: { in: scanIds } }, data: { repositoryId: repo.id } });
        const dyn = await tx.securityFinding.findMany({ where: { repositoryId: demo.id, targetId: t.id } });
        let discarded = 0;
        for (const f of dyn) {
          const fake = f.isSimulated && ["OPEN", "IN_FIX", "AWAITING_RETEST", "RISK_ACCEPTED"].includes(f.status);
          if (fake) discarded++;
          await tx.securityFinding.update({
            where: { id: f.id },
            data: {
              // achados do portão de uma entrega do projeto de exemplo ficam com a entrega
              ...(f.workspaceId ? {} : { repositoryId: repo.id }),
              ...(fake
                ? {
                    status: "FALSE_POSITIVE" as const,
                    triaged: true,
                    triageNote: "Gerado pelo modo simulação para um alvo real: não é resultado de teste real e foi descartado. O alvo agora só é testado de verdade.",
                    history: [...hist(f.history), { at: now.toISOString(), by: "AgentHub", from: f.status, to: "FALSE_POSITIVE", note: "Achado simulado atribuído a alvo real: descartado na separação do projeto de exemplo." }] as unknown as Prisma.InputJsonValue,
                  }
                : {}),
            },
          });
        }
        const ids = dyn.filter((f) => !f.workspaceId).map((f) => f.id);
        await tx.securityAlert.updateMany({ where: { repositoryId: demo.id, OR: [{ findingId: { in: ids } }, { scanId: { in: scanIds } }] }, data: { repositoryId: repo.id } });
        if (discarded) await tx.securityAlert.updateMany({ where: { findingId: { in: dyn.filter((f) => f.isSimulated).map((f) => f.id) }, acknowledgedAt: null }, data: { acknowledgedAt: now, acknowledgedBy: "AgentHub (achado simulado descartado)" } });
        await tx.securityTargetAudit.create({ data: { targetId: t.id, action: "migrated", by: "AgentHub", detail: { from: demo.name, to: repo.name, company: names.company, schedules, scans: scanIds.length, findings: ids.length, discarded } } });
        await tx.event.create({ data: { type: "SECURITY_TARGET_MOVED", summary: `Alvo ${t.host} saiu do projeto de exemplo e foi para "${repo.name}" (${names.company}), com ${scanIds.length} execução(ões) e ${schedules} agenda(s).` } });
        out.moved.push({ host: t.host, from: demo.name, to: repo.name, schedules, scans: scanIds.length, findings: ids.length, discarded });
      });
    }
    // O projeto de exemplo fica com as agendas padrão apontando para o alvo de exemplo.
    const demoTarget = await db.securityTarget.findFirst({ where: { repositoryId: demo.id, archivedAt: null }, orderBy: { createdAt: "asc" } });
    const have = await db.securitySchedule.findMany({ where: { repositoryId: demo.id } });
    for (const s of DEFAULT_SCHEDULES) {
      const cur = have.find((h) => h.frequency === s.frequency);
      if (!cur) {
        if (!out.moved.length) continue; // só recria o que a separação levou
        await db.securitySchedule.create({ data: { repositoryId: demo.id, frequency: s.frequency, hour: s.hour, minute: s.minute, weekday: s.weekday ?? null, monthDay: s.monthDay ?? null, nextRunAt: nextRunAt(s), targetId: demoTarget?.id ?? null } });
      } else if (!cur.targetId && demoTarget) {
        await db.securitySchedule.update({ where: { id: cur.id }, data: { targetId: demoTarget.id } });
      }
    }
  }
  return out;
}
