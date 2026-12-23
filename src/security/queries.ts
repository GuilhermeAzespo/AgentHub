// Consultas das telas de segurança. SOMENTE NO SERVIDOR.
import type { Prisma } from "@prisma/client";
import { prisma } from "@/persistence/db";
import { authorizationState } from "./target";
import { countBySeverity, effectiveStatus, isActive, isBlocking, securityScore, SEVERITY_RANK, type FindingStatus, type Severity } from "./types";

const OPEN_STATUSES: FindingStatus[] = ["OPEN", "IN_FIX", "AWAITING_RETEST", "RISK_ACCEPTED"];

export async function openSecurityAlertsCount(): Promise<number> {
  return prisma.securityAlert.count({ where: { acknowledgedAt: null } }).catch(() => 0);
}

export async function openSecurityAlerts(take = 20) {
  return prisma.securityAlert.findMany({ where: { acknowledgedAt: null }, orderBy: { createdAt: "desc" }, take });
}

/** Visão geral por projeto: score, abertos por severidade, tendência, próximas execuções. */
export async function securityOverview() {
  const repos = await prisma.repository.findMany({
    orderBy: { createdAt: "asc" },
    include: {
      company: { select: { id: true, name: true } },
      securitySchedules: { orderBy: { frequency: "asc" }, include: { target: { select: { id: true, url: true, label: true } } } },
      securityTargets: { where: { archivedAt: null }, orderBy: { createdAt: "asc" } },
      securityScans: {
        orderBy: { startedAt: "desc" },
        take: 12,
        select: { id: true, kind: true, status: true, startedAt: true, counts: true, isSimulated: true, trigger: true, profile: true, targetSnapshot: true, reports: { orderBy: { generatedAt: "desc" }, take: 1, select: { id: true, fileName: true, generatedAt: true } } },
      },
    },
  });
  const findings = await prisma.securityFinding.findMany({
    where: { status: { in: OPEN_STATUSES } },
    select: { id: true, repositoryId: true, severity: true, status: true, riskAcceptedUntil: true, isSimulated: true, title: true, recommendation: true, dueAt: true, targetHost: true, location: true },
  });
  const now = new Date();
  return repos.map((r) => {
    const mine = findings.filter((f) => f.repositoryId === r.id && isActive(f, now));
    const open = countBySeverity(mine);
    const blocking = mine.filter((f) => isBlocking(f, now)).length;
    const accepted = findings.filter((f) => f.repositoryId === r.id && effectiveStatus(f, now) === "RISK_ACCEPTED").length;
    // Tendência: abertos (C+H+M+L) ao fim de cada execução, da mais antiga para a mais recente.
    const trend = [...r.securityScans]
      .reverse()
      .filter((s) => s.status !== "RUNNING")
      .map((s) => {
        const c = (s.counts ?? {}) as Partial<Record<Severity, number>>;
        return { at: s.startedAt, total: (c.CRITICAL ?? 0) + (c.HIGH ?? 0) + (c.MEDIUM ?? 0) + (c.LOW ?? 0), blocking: (c.CRITICAL ?? 0) + (c.HIGH ?? 0) };
      });
    return {
      repo: { id: r.id, name: r.name, kind: r.kind, isDemo: r.isDemo },
      score: securityScore(open),
      open,
      blocking,
      accepted,
      simulated: mine.some((f) => f.isSimulated) || r.securityScans.some((s) => s.isSimulated),
      trend,
      lastScan: r.securityScans[0] ?? null,
      schedules: r.securitySchedules,
      targets: r.securityTargets.map((t) => ({ ...t, auth: authorizationState(t, now) })),
      company: r.company?.name ?? null,
      /** alvo atual: o primeiro ativo e autorizado; se não houver, o primeiro ativo */
      currentTarget: (() => {
        const list = r.securityTargets.filter((t) => t.enabled);
        const t = list.find((x) => authorizationState(x, now).valid) ?? list[0] ?? null;
        return t ? { ...t, auth: authorizationState(t, now) } : null;
      })(),
      /** as 3 recomendações mais urgentes (bloqueantes primeiro, depois severidade e prazo) */
      urgent: mine
        .filter((f) => effectiveStatus(f, now) !== "RISK_ACCEPTED")
        .sort((a, b) => Number(isBlocking(b, now)) - Number(isBlocking(a, now)) || SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || (a.dueAt?.getTime() ?? Infinity) - (b.dueAt?.getTime() ?? Infinity))
        .slice(0, 3),
      lastFinished: r.securityScans.find((s) => s.status !== "RUNNING") ?? null,
    };
  });
}

export interface FindingFilters {
  repo?: string;
  severity?: string;
  status?: string;
  owner?: string;
}

export async function listFindings(f: FindingFilters) {
  const where: Prisma.SecurityFindingWhereInput = {};
  if (f.repo) where.repositoryId = f.repo;
  if (f.severity && ["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"].includes(f.severity)) where.severity = f.severity as Severity;
  if (f.owner) where.assigneeAgentId = f.owner;
  const status = f.status ?? "ativos";
  if (status === "ativos") where.status = { in: OPEN_STATUSES };
  else if (["OPEN", "IN_FIX", "AWAITING_RETEST", "FIXED", "FALSE_POSITIVE", "RISK_ACCEPTED"].includes(status)) where.status = status as FindingStatus;
  const list = await prisma.securityFinding.findMany({
    where,
    include: { repository: { select: { id: true, name: true } }, assigneeAgent: { select: { id: true, name: true, avatarColor: true } }, mission: { select: { id: true, title: true } } },
    orderBy: { updatedAt: "desc" },
    take: 300,
  });
  const now = new Date();
  const rows = list.map((x) => ({ ...x, effective: effectiveStatus(x, now) }));
  // "ativos": esconde aceite de risco ainda válido? Não: mostra, mas o bloqueio é calculado pelo status efetivo.
  return rows.sort((a, b) => Number(isBlocking(b, now)) - Number(isBlocking(a, now)) || SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || b.updatedAt.getTime() - a.updatedAt.getTime());
}

export async function securityOwners() {
  return prisma.agent.findMany({ where: { slug: { in: ["kai", "otto", "bia", "rex"] } }, select: { id: true, name: true }, orderBy: { order: "asc" } });
}

export async function recentScans(take = 15) {
  return prisma.securityScan.findMany({ orderBy: { startedAt: "desc" }, take, include: { repository: { select: { name: true } }, mission: { select: { id: true, title: true } }, target: { select: { url: true } } } });
}

export async function getFindingDetail(id: string) {
  return prisma.securityFinding.findUnique({
    where: { id },
    include: {
      repository: { select: { id: true, name: true } },
      assigneeAgent: { select: { id: true, name: true, avatarColor: true } },
      mission: { select: { id: true, title: true } },
      workspace: { select: { id: true, status: true } },
      scan: { select: { id: true, kind: true, startedAt: true } },
    },
  });
}

export async function getScanDetail(id: string) {
  return prisma.securityScan.findUnique({
    where: { id },
    include: {
      repository: { select: { id: true, name: true, company: { select: { name: true } } } },
      mission: { select: { id: true, title: true } },
      target: { select: { id: true, url: true, label: true } },
      reports: { orderBy: { generatedAt: "desc" }, take: 10, select: { id: true, fileName: true, sha256: true, sizeBytes: true, isSimulated: true, generatedBy: true, generatedAt: true } },
    },
  });
}

/** Aba Segurança da entrega: execuções do portão e achados do workspace. */
export async function deliverySecurity(workspaceId: string) {
  const [scans, findings] = await Promise.all([
    prisma.securityScan.findMany({ where: { workspaceId }, orderBy: { startedAt: "desc" }, take: 20 }),
    prisma.securityFinding.findMany({ where: { workspaceId }, include: { assigneeAgent: { select: { id: true, name: true, avatarColor: true } } }, orderBy: { createdAt: "asc" } }),
  ]);
  const now = new Date();
  const rows = findings
    .map((f) => ({ ...f, effective: effectiveStatus(f, now) }))
    .sort((a, b) => Number(isBlocking(b, now)) - Number(isBlocking(a, now)) || SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]);
  return { scans, findings: rows, blocking: rows.filter((f) => isBlocking(f, now)).length };
}
