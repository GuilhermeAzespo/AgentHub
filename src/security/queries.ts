// Consultas das telas de segurança. SOMENTE NO SERVIDOR.
import type { Prisma } from "@prisma/client";
import { prisma } from "@/persistence/db";
import { authorizationState, pickCurrentTarget } from "./target";
import { targetSnapshot } from "./targets";
import { countBySeverity, effectiveStatus, isActive, isBlocking, securityScore, SEVERITY_RANK, type FindingStatus, type Severity } from "./types";

const OPEN_STATUSES: FindingStatus[] = ["OPEN", "IN_FIX", "AWAITING_RETEST", "RISK_ACCEPTED"];

export async function openSecurityAlertsCount(): Promise<number> {
  // Conta avisos agrupados (a mesma falha repetida é um aviso só), como a tela mostra.
  const list = await prisma.securityAlert.findMany({ where: { acknowledgedAt: null }, select: { id: true, kind: true, title: true, repositoryId: true, createdAt: true }, take: 500 }).catch(() => []);
  return groupAlerts(list).length;
}

export async function openSecurityAlerts(take = 20) {
  const list = await prisma.securityAlert.findMany({ where: { acknowledgedAt: null }, orderBy: { createdAt: "desc" }, take: 200 });
  return groupAlerts(list).slice(0, take);
}

/** Agrupa avisos iguais (mesmo tipo + título + projeto): um cartão com "N ocorrências". */
export function groupAlerts<T extends { id: string; kind: string; title: string; repositoryId: string | null; createdAt: Date; seenCount?: number | null; lastSeenAt?: Date | null }>(list: T[]) {
  const groups = new Map<string, T & { ids: string[]; occurrences: number; lastAt: Date }>();
  for (const a of list) {
    const k = `${a.kind}|${a.repositoryId ?? ""}|${a.title.trim().toLowerCase()}`;
    const last = a.lastSeenAt ?? a.createdAt;
    const g = groups.get(k);
    if (!g) groups.set(k, { ...a, ids: [a.id], occurrences: a.seenCount ?? 1, lastAt: last });
    else {
      g.ids.push(a.id);
      g.occurrences += a.seenCount ?? 1;
      if (last > g.lastAt) g.lastAt = last;
    }
  }
  return [...groups.values()];
}

/**
 * Críticos/altos ainda abertos (projeto e entregas em andamento). Vem dos achados,
 * não dos avisos: "marcar como visto" não tira nada daqui.
 */
export async function openBlockingFindings(take = 20) {
  const list = await prisma.securityFinding.findMany({
    where: { severity: { in: ["CRITICAL", "HIGH"] }, status: { in: ["OPEN", "IN_FIX", "AWAITING_RETEST", "RISK_ACCEPTED"] } },
    include: { repository: { select: { id: true, name: true } }, workspace: { select: { status: true, missionId: true } } },
    orderBy: { createdAt: "asc" },
  });
  const now = new Date();
  return list
    .filter((f) => isBlocking(f, now) && (!f.workspace || OPEN_DELIVERY.includes(f.workspace.status)))
    .sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity])
    .slice(0, take);
}

const OPEN_DELIVERY = ["IN_PROGRESS", "IN_REVIEW", "AWAITING_APPROVAL"] as string[];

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
        select: { id: true, kind: true, status: true, aiStatus: true, startedAt: true, counts: true, isSimulated: true, trigger: true, profile: true, targetSnapshot: true, reports: { orderBy: { generatedAt: "desc" }, take: 1, select: { id: true, fileName: true, generatedAt: true } } },
      },
    },
  });
  const findings = await prisma.securityFinding.findMany({
    where: { status: { in: OPEN_STATUSES } },
    select: { id: true, repositoryId: true, workspaceId: true, fingerprint: true, ruleId: true, severity: true, status: true, riskAcceptedUntil: true, isSimulated: true, title: true, recommendation: true, dueAt: true, targetHost: true, location: true, seenCount: true, workspace: { select: { status: true } } },
  });
  const now = new Date();
  return repos.map((r) => {
    // Mesma regra do PDF de checagem do projeto: achados do projeto (fora de entrega), um por impressão digital.
    const mine = projectFindings(findings, r.id, now);
    const open = countBySeverity(mine);
    const blocking = mine.filter((f) => isBlocking(f, now)).length;
    const accepted = mine.filter((f) => effectiveStatus(f, now) === "RISK_ACCEPTED").length;
    // Entregas em andamento com crítico/alto: contam à parte (bloqueiam a entrega, não o score do projeto).
    const deliveryBlocking = findings.filter((f) => f.repositoryId === r.id && f.workspaceId && f.workspace && OPEN_DELIVERY.includes(f.workspace.status) && isBlocking(f, now)).length;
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
      deliveryBlocking,
      accepted,
      simulated: mine.some((f) => f.isSimulated) || r.securityScans.some((s) => s.isSimulated),
      trend,
      lastScan: r.securityScans[0] ?? null,
      schedules: r.securitySchedules.map((s) => ({ ...s, lastAiStatus: r.securityScans.find((x) => x.id === s.lastScanId)?.aiStatus ?? null })),
      targets: r.securityTargets.map((t) => ({ ...t, auth: authorizationState(t, now) })),
      company: r.company?.name ?? null,
      /** alvo atual (mesma regra do portão e das agendas) na visão única do alvo */
      currentTarget: (() => {
        const t = pickCurrentTarget(r.securityTargets, { now });
        return t ? { id: t.id, auth: authorizationState(t, now), view: targetSnapshot(t, { company: r.company?.name ?? null, project: r.name }) } : null;
      })(),
      companyMissing: !r.company,
      /** as 3 recomendações mais urgentes (bloqueantes primeiro, depois severidade e prazo) */
      urgent: urgentRecommendations(mine, now),
      lastFinished: r.securityScans.find((s) => s.status !== "RUNNING") ?? null,
    };
  });
}

type PostureRow = { repositoryId: string | null; workspaceId: string | null; fingerprint: string; severity: Severity; status: FindingStatus; riskAcceptedUntil: Date | null };

/** Achados ativos do projeto (fora de entrega), um por impressão digital: base do score, do painel e do PDF. */
export function projectFindings<T extends PostureRow>(all: T[], repositoryId: string, now = new Date()): T[] {
  const seen = new Set<string>();
  return all.filter((f) => {
    if (f.repositoryId !== repositoryId || f.workspaceId || !isActive(f, now) || seen.has(f.fingerprint)) return false;
    seen.add(f.fingerprint);
    return true;
  });
}

/**
 * As 3 recomendações mais urgentes, sem repetir: ocorrências da mesma regra com o
 * mesmo título viram um item só com "N ocorrências".
 */
export function urgentRecommendations<T extends PostureRow & { id: string; title: string; ruleId: string; dueAt: Date | null; recommendation: string; location: string }>(mine: T[], now = new Date(), take = 3) {
  const sorted = mine
    .filter((f) => effectiveStatus(f, now) !== "RISK_ACCEPTED")
    .sort((a, b) => Number(isBlocking(b, now)) - Number(isBlocking(a, now)) || SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || (a.dueAt?.getTime() ?? Infinity) - (b.dueAt?.getTime() ?? Infinity));
  const groups = new Map<string, T & { occurrences: number; locations: string[] }>();
  for (const f of sorted) {
    const k = `${f.ruleId}|${f.title.trim().toLowerCase()}`;
    const g = groups.get(k);
    if (g) {
      g.occurrences++;
      g.locations.push(f.location);
    } else groups.set(k, { ...f, occurrences: 1, locations: [f.location] });
  }
  return [...groups.values()].slice(0, take);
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
  else if (["OPEN", "IN_FIX", "AWAITING_RETEST", "FIXED", "FALSE_POSITIVE", "RISK_ACCEPTED", "DUPLICATE"].includes(status)) where.status = status as FindingStatus;
  else if (status !== "todos") where.status = { in: OPEN_STATUSES };
  else where.status = { not: "DUPLICATE" };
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
      suppression: { select: { decidedBy: true, source: true, validUntil: true, revokedAt: true, reason: true } },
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
      reports: { orderBy: [{ version: "desc" }, { generatedAt: "desc" }], take: 10, select: { id: true, fileName: true, sha256: true, sizeBytes: true, isSimulated: true, generatedBy: true, generatedAt: true, version: true, aiStatus: true } },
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
