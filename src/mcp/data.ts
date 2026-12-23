// Consultas do MCP (servidor). Só leitura e sempre resumida: nada de segredo,
// credencial, chave de preview, patch completo ou log bruto. Evidência de
// segurança sai mascarada (maskEvidence) e todo texto passa por maskOutput.
import { prisma } from "@/persistence/db";
import { deriveMissionLife } from "@/domain/lifecycle";
import { isMissionRunning } from "@/orchestrator/engine";
import { listDeliveries as listDeliveryRows } from "@/lib/queries";
import { performanceData, type Period } from "@/lib/performance";
import { providerStatus } from "@/providers";
import { ALL_PROVIDERS, PROVIDERS } from "@/providers/catalog";
import { providerDiagnostic } from "@/providers/diagnosis-view";
import { keySources } from "@/lib/llm-server";
import { scanResultLabel, type AiAnalysis } from "@/security/ai-status";
import { authorizationState } from "@/security/target";
import { maskEvidence, maskSecrets } from "@/security/types";
import { listWorkers, queueDepth } from "@/cluster/queue";
import { encodeCursor } from "./guard";

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const cut = (s: string | null | undefined, n: number) => {
  if (!s) return s ?? null;
  const m = maskSecrets(s);
  return m.length > n ? `${m.slice(0, n)}… (cortado)` : m;
};

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

function page<T>(rows: T[], offset: number, limit: number): Page<T> {
  const more = rows.length > limit;
  return {
    items: rows.slice(0, limit),
    nextCursor: more ? encodeCursor(offset + limit) : null,
  };
}

export class NotFound extends Error {}

// ------------------------------------------------------------------ sistema

export async function systemStatus() {
  let db: "ok" | "error" = "ok";
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    db = "error";
  }
  const st = providerStatus();
  const [byStatus, pendingApprovals, openFindings, aiPending, providers, workers, queued] =
    await Promise.all([
      prisma.mission.groupBy({ by: ["status"], _count: { _all: true } }),
      prisma.approval.count({ where: { status: "PENDING" } }),
      prisma.securityFinding.groupBy({
        by: ["severity"],
        where: { status: "OPEN", duplicateOfId: null },
        _count: { _all: true },
      }),
      prisma.securityScan.count({ where: { aiStatus: "pending" } }),
      providerSummary(),
      listWorkers(prisma).catch(() => []),
      queueDepth(prisma).catch(() => 0),
    ]);
  const alive = workers.filter((w) => w.alive);
  return {
    service: "agenthub",
    db,
    time: new Date().toISOString(),
    provider: { profile: st.profile, label: st.label, simulated: st.isMock },
    missions: Object.fromEntries(
      byStatus.map((x) => [x.status, x._count._all]),
    ),
    pendingApprovals,
    openFindings: Object.fromEntries(
      openFindings.map((x) => [x.severity, x._count._all]),
    ),
    securityScansAwaitingAi: aiPending,
    // Divisão entre hosts: só host, capacidade e ocupação (sem ids de processo).
    workers: {
      alive: alive.length,
      acceptingMissions: alive.filter((w) => w.acceptsMissions).length,
      capacity: alive.filter((w) => w.acceptsMissions).reduce((s, w) => s + w.capacity, 0),
      running: alive.reduce((s, w) => s + w.running, 0),
      queued,
      hosts: alive.map((w) => ({ host: w.host, acceptsMissions: w.acceptsMissions, capacity: w.capacity, running: w.running })),
    },
    providers: providers.map((p) => ({
      id: p.id,
      name: p.name,
      state: p.state,
      stateLabel: p.stateLabel,
    })),
  };
}

// ------------------------------------------------------------------ missões

const MISSION_STATUSES = [
  "DRAFT",
  "PLANNING",
  "RUNNING",
  "AWAITING_APPROVAL",
  "PAUSED",
  "COMPLETED",
  "FAILED",
  "CANCELLED",
] as const;
export type MissionStatusFilter = (typeof MISSION_STATUSES)[number];
export { MISSION_STATUSES };

export async function listMissions(f: {
  status?: MissionStatusFilter;
  offset: number;
  limit: number;
}) {
  const rows = await prisma.mission.findMany({
    where: f.status ? { status: f.status } : undefined,
    orderBy: { createdAt: "desc" },
    skip: f.offset,
    take: f.limit + 1,
    select: {
      id: true,
      title: true,
      status: true,
      waitReason: true,
      resumeAt: true,
      heartbeatAt: true,
      queuedAt: true,
      runnerId: true,
      stage: true,
      lastError: true,
      createdAt: true,
      updatedAt: true,
      tasks: { select: { status: true } },
      approvals: { where: { status: "PENDING" }, select: { kind: true } },
    },
  });
  const now = new Date();
  return page(
    rows.map((m) => {
      const life = deriveMissionLife(
        {
          ...m,
          pending: m.approvals.map((a) => a.kind),
          runningHere: isMissionRunning(m.id),
        },
        now,
      );
      return {
        id: m.id,
        title: m.title,
        status: m.status,
        state: life.label,
        detail: cut(life.detail, 300),
        worker: life.host ?? null,
        tasks: {
          total: m.tasks.length,
          done: m.tasks.filter((t) => t.status === "DONE").length,
        },
        pendingApprovals: m.approvals.length,
        createdAt: iso(m.createdAt),
        updatedAt: iso(m.updatedAt),
      };
    }),
    f.offset,
    f.limit,
  );
}

export async function getMission(id: string) {
  const m = await prisma.mission.findUnique({
    where: { id },
    include: {
      tasks: {
        orderBy: { order: "asc" },
        select: {
          key: true,
          title: true,
          status: true,
          attempts: true,
          assignee: { select: { name: true } },
        },
      },
      approvals: {
        where: { status: "PENDING" },
        select: { id: true, kind: true, title: true, createdAt: true },
      },
      events: {
        orderBy: { createdAt: "desc" },
        take: 20,
        select: { type: true, summary: true, createdAt: true },
      },
      workspace: {
        select: {
          id: true,
          status: true,
          branch: true,
          baseBranch: true,
          _count: { select: { changes: true, commits: true } },
        },
      },
    },
  });
  if (!m) throw new NotFound("Missão não encontrada.");
  const life = deriveMissionLife(
    {
      ...m,
      pending: m.approvals.map((a) => a.kind),
      runningHere: isMissionRunning(m.id),
      workspace: m.workspace
        ? {
            status: m.workspace.status,
            changes: m.workspace._count.changes,
            commits: m.workspace._count.commits,
          }
        : null,
    },
    new Date(),
  );
  return {
    id: m.id,
    title: m.title,
    objective: cut(m.objective, 2000),
    status: m.status,
    state: {
      key: life.key,
      label: life.label,
      detail: cut(life.detail, 500),
      next: cut(life.next, 300),
      worker: life.host ?? null,
      queuedAt: iso(m.queuedAt),
    },
    autonomy: m.autonomy,
    sensitive: m.sensitive,
    planSummary: cut(m.planSummary, 2000),
    result: cut(m.result, 4000),
    waitReason: cut(m.waitReason, 500),
    resumeAt: iso(m.resumeAt),
    stage: m.stage,
    lastError: cut(m.lastError, 500),
    usage: {
      calls: m.calls,
      maxCalls: m.maxCalls,
      iterations: m.iterations,
      maxIterations: m.maxIterations,
      inputTokens: m.inputTokens,
      outputTokens: m.outputTokens,
      costUsd: m.totalCostUsd,
    },
    tasks: m.tasks.map((t) => ({
      key: t.key,
      title: t.title,
      status: t.status,
      assignee: t.assignee.name,
      attempts: t.attempts,
    })),
    pendingApprovals: m.approvals.map((a) => ({
      id: a.id,
      kind: a.kind,
      title: a.title,
      createdAt: iso(a.createdAt),
    })),
    delivery: m.workspace
      ? {
          status: m.workspace.status,
          branch: m.workspace.branch,
          baseBranch: m.workspace.baseBranch,
          changes: m.workspace._count.changes,
          commits: m.workspace._count.commits,
        }
      : null,
    recentEvents: m.events.map((e) => ({
      type: e.type,
      summary: cut(e.summary, 300),
      at: iso(e.createdAt),
    })),
    createdAt: iso(m.createdAt),
    startedAt: iso(m.startedAt),
    completedAt: iso(m.completedAt),
  };
}

const TASK_STATUSES = [
  "TODO",
  "IN_PROGRESS",
  "IN_REVIEW",
  "AWAITING_APPROVAL",
  "DONE",
  "FAILED",
  "CANCELLED",
] as const;
export type TaskStatusFilter = (typeof TASK_STATUSES)[number];
export { TASK_STATUSES };

export async function listTasks(f: {
  missionId?: string;
  status?: TaskStatusFilter;
  offset: number;
  limit: number;
}) {
  const rows = await prisma.task.findMany({
    where: {
      ...(f.missionId ? { missionId: f.missionId } : {}),
      ...(f.status ? { status: f.status } : {}),
    },
    orderBy: [{ updatedAt: "desc" }],
    skip: f.offset,
    take: f.limit + 1,
    select: {
      id: true,
      key: true,
      title: true,
      status: true,
      attempts: true,
      maxAttempts: true,
      updatedAt: true,
      assignee: { select: { name: true } },
      mission: { select: { id: true, title: true } },
    },
  });
  return page(
    rows.map((t) => ({
      id: t.id,
      key: t.key,
      title: t.title,
      status: t.status,
      assignee: t.assignee.name,
      attempts: `${t.attempts}/${t.maxAttempts}`,
      mission: { id: t.mission.id, title: t.mission.title },
      updatedAt: iso(t.updatedAt),
    })),
    f.offset,
    f.limit,
  );
}

// ------------------------------------------------------------------ entregas

export async function listDeliveries(f: { offset: number; limit: number }) {
  const all = await listDeliveryRows();
  const rows = all.slice(f.offset, f.offset + f.limit + 1);
  return page(
    rows.map((d) => ({
      missionId: d.mission.id,
      title: d.mission.title,
      state: d.life.label,
      detail: cut(d.life.detail, 300),
      checklist: d.checklist,
      pullRequest: d.pullRequest
        ? {
            status: d.pullRequest.status,
            number: d.pullRequest.number,
            url: d.pullRequest.url,
          }
        : null,
      changes: d._count.changes,
      commits: d._count.commits,
      simulated: d.isSimulated,
      lastActivity: {
        at: iso(d.lastActivity.createdAt),
        summary: cut(d.lastActivity.summary, 200),
      },
    })),
    f.offset,
    f.limit,
  );
}

export async function getDelivery(missionId: string) {
  const d = await prisma.missionWorkspace.findUnique({
    where: { missionId },
    select: {
      status: true,
      branch: true,
      baseBranch: true,
      isSimulated: true,
      remoteError: true,
      reviewRounds: true,
      securityRounds: true,
      decidedBy: true,
      decidedAt: true,
      repository: { select: { name: true, owner: true, repo: true } },
      mission: { select: { id: true, title: true, status: true } },
      changes: {
        orderBy: { path: "asc" },
        take: 100,
        select: { path: true, type: true, additions: true, deletions: true },
      },
      commits: {
        orderBy: { createdAt: "desc" },
        take: 20,
        select: {
          sha: true,
          remoteSha: true,
          message: true,
          additions: true,
          deletions: true,
          createdAt: true,
        },
      },
      testRuns: {
        orderBy: [{ round: "desc" }, { createdAt: "asc" }],
        take: 12,
        select: {
          round: true,
          kind: true,
          command: true,
          status: true,
          summary: true,
          durationMs: true,
        },
      },
      reviews: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: {
          round: true,
          verdict: true,
          summary: true,
          risks: true,
          requestedChanges: true,
        },
      },
      pullRequest: {
        select: {
          status: true,
          number: true,
          url: true,
          checksStatus: true,
          unavailableReason: true,
        },
      },
      securityScans: {
        orderBy: { startedAt: "desc" },
        take: 1,
        select: {
          id: true,
          status: true,
          aiStatus: true,
          counts: true,
          finishedAt: true,
        },
      },
    },
  });
  if (!d) throw new NotFound("Entrega não encontrada para esta missão.");
  const round = d.testRuns[0]?.round;
  const scan = d.securityScans[0];
  return {
    mission: d.mission,
    status: d.status,
    repository:
      d.repository.owner && d.repository.repo
        ? `${d.repository.owner}/${d.repository.repo}`
        : d.repository.name,
    branch: d.branch,
    baseBranch: d.baseBranch,
    simulated: d.isSimulated,
    remoteError: cut(d.remoteError, 300),
    changes: d.changes,
    commits: d.commits.map((c) => ({
      sha: (c.remoteSha ?? c.sha).slice(0, 12),
      message: cut(c.message, 300),
      additions: c.additions,
      deletions: c.deletions,
      at: iso(c.createdAt),
    })),
    tests: d.testRuns
      .filter((t) => t.round === round)
      .map((t) => ({
        kind: t.kind,
        command: t.command,
        status: t.status,
        summary: cut(t.summary, 300),
        durationMs: t.durationMs,
      })),
    review: d.reviews[0]
      ? {
          ...d.reviews[0],
          summary: cut(d.reviews[0].summary, 1500),
          risks: d.reviews[0].risks.map((r) => cut(r, 300)),
          requestedChanges: d.reviews[0].requestedChanges.map((r) =>
            cut(r, 300),
          ),
        }
      : null,
    pullRequest: d.pullRequest,
    security: scan
      ? {
          scanId: scan.id,
          status: scan.status,
          result: scanResultLabel(scan.status, scan.aiStatus).label,
          counts: scan.counts,
          finishedAt: iso(scan.finishedAt),
        }
      : null,
    decision: d.decidedBy ? { by: d.decidedBy, at: iso(d.decidedAt) } : null,
    note: "Merge e deploy não são feitos via MCP: só o usuário aprova na tela de Entregas.",
  };
}

// ------------------------------------------------------------------ segurança

export async function listSecurityTargets(f: {
  repositoryId?: string;
  offset: number;
  limit: number;
}) {
  const rows = await prisma.securityTarget.findMany({
    where: {
      archivedAt: null,
      ...(f.repositoryId ? { repositoryId: f.repositoryId } : {}),
    },
    orderBy: { createdAt: "desc" },
    skip: f.offset,
    take: f.limit + 1,
    select: {
      id: true,
      label: true,
      url: true,
      kind: true,
      host: true,
      environment: true,
      enabled: true,
      isDemo: true,
      allowedTests: true,
      authorizedBy: true,
      authorizedAt: true,
      authorizationExpiresAt: true,
      internalConfirmedBy: true,
      lastCheckedAt: true,
      repository: { select: { id: true, name: true } },
    },
  });
  const now = new Date();
  return page(
    rows.map((t) => {
      const a = authorizationState(t, now);
      return {
        id: t.id,
        label: t.label || t.host,
        url: t.url,
        kind: t.kind,
        environment: t.environment,
        project: t.repository
          ? { id: t.repository.id, name: t.repository.name }
          : null,
        enabled: t.enabled,
        demo: t.isDemo,
        authorization: {
          valid: a.valid,
          state: a.state,
          label: a.label,
          expiresAt: iso(t.authorizationExpiresAt),
        },
        internalConfirmed:
          t.environment !== "INTERNAL" || !!t.internalConfirmedBy,
        allowedTests: t.allowedTests,
        dynamicTestsAllowed:
          t.enabled &&
          a.valid &&
          (t.environment !== "INTERNAL" || !!t.internalConfirmedBy),
        lastCheckedAt: iso(t.lastCheckedAt),
      };
    }),
    f.offset,
    f.limit,
  );
}

function scanRow(s: {
  id: string;
  kind: string;
  trigger: string;
  status: string;
  aiStatus: string;
  profile: string;
  counts: unknown;
  startedAt: Date;
  finishedAt: Date | null;
  durationMs: number;
  isSimulated: boolean;
  requestedBy: string | null;
  repository: { id: string; name: string } | null;
  target: { id: string; label: string; host: string } | null;
  missionId: string | null;
}) {
  const r = scanResultLabel(s.status, s.aiStatus);
  return {
    id: s.id,
    kind: s.kind,
    trigger: s.trigger,
    profile: s.profile,
    status: s.status,
    result: r.label,
    approved: r.approved,
    aiPending: r.aiPending,
    aiStatus: s.aiStatus || null,
    counts: s.counts,
    project: s.repository,
    target: s.target
      ? { id: s.target.id, label: s.target.label || s.target.host }
      : null,
    missionId: s.missionId,
    simulated: s.isSimulated,
    requestedBy: s.requestedBy,
    startedAt: iso(s.startedAt),
    finishedAt: iso(s.finishedAt),
    durationMs: s.durationMs,
  };
}

const SCAN_SELECT = {
  id: true,
  kind: true,
  trigger: true,
  status: true,
  aiStatus: true,
  profile: true,
  counts: true,
  startedAt: true,
  finishedAt: true,
  durationMs: true,
  isSimulated: true,
  requestedBy: true,
  missionId: true,
  repository: { select: { id: true, name: true } },
  target: { select: { id: true, label: true, host: true } },
} as const;

export async function listSecurityRuns(f: {
  repositoryId?: string;
  targetId?: string;
  offset: number;
  limit: number;
}) {
  const rows = await prisma.securityScan.findMany({
    where: {
      ...(f.repositoryId ? { repositoryId: f.repositoryId } : {}),
      ...(f.targetId ? { targetId: f.targetId } : {}),
    },
    orderBy: { startedAt: "desc" },
    skip: f.offset,
    take: f.limit + 1,
    select: SCAN_SELECT,
  });
  return page(rows.map(scanRow), f.offset, f.limit);
}

export async function getSecurityRun(id: string) {
  const s = await prisma.securityScan.findUnique({
    where: { id },
    select: {
      ...SCAN_SELECT,
      summary: true,
      verdict: true,
      scope: true,
      tools: true,
      phases: true,
      aiAnalysis: true,
      aiNextRetryAt: true,
      reports: {
        orderBy: { version: "desc" },
        select: {
          version: true,
          fileName: true,
          generatedAt: true,
          aiStatus: true,
          sha256: true,
        },
      },
    },
  });
  if (!s) throw new NotFound("Execução de segurança não encontrada.");
  const ai = (s.aiAnalysis ?? {}) as Partial<AiAnalysis>;
  const tools = Array.isArray(s.tools)
    ? (s.tools as {
        name?: string;
        status?: string;
        findings?: number;
        note?: string;
      }[])
    : [];
  const phases = Array.isArray(s.phases)
    ? (s.phases as {
        key?: string;
        label?: string;
        status?: string;
        note?: string;
      }[])
    : [];
  return {
    ...scanRow(s),
    scope: cut(s.scope, 600),
    summary: cut(s.summary, 3000),
    verdict: cut(s.verdict, 2000),
    tools: tools.map((t) => ({
      name: t.name,
      status: t.status,
      findings: t.findings,
      note: cut(t.note ?? null, 200),
    })),
    phases: phases.map((p) => ({
      key: p.key,
      label: p.label,
      status: p.status,
      note: cut(p.note ?? null, 200),
    })),
    aiAnalysis: {
      status: s.aiStatus || null,
      rex: ai.rex ?? null,
      bia: ai.bia ?? null,
      cause: ai.cause ?? null,
      reason: cut(ai.reason ?? null, 300),
      attempts: ai.attempts ?? 0,
      nextRetryAt: iso(s.aiNextRetryAt),
      decision: ai.decision
        ? { kind: ai.decision.kind, by: ai.decision.by, at: ai.decision.at }
        : null,
    },
    reports: s.reports.map((r) => ({
      version: r.version,
      fileName: r.fileName,
      aiStatus: r.aiStatus || null,
      generatedAt: iso(r.generatedAt),
      sha256: r.sha256,
      // download com sessão do painel (o MCP não serve o PDF)
      path: `/api/security/scans/${s.id}/report.pdf?v=${r.version}`,
    })),
  };
}

const SEVERITIES = ["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"] as const;
const FINDING_STATUSES = [
  "OPEN",
  "IN_FIX",
  "AWAITING_RETEST",
  "FIXED",
  "FALSE_POSITIVE",
  "RISK_ACCEPTED",
  "DUPLICATE",
] as const;
export { SEVERITIES, FINDING_STATUSES };

export async function listSecurityFindings(f: {
  repositoryId?: string;
  scanId?: string;
  severity?: (typeof SEVERITIES)[number];
  status?: string;
  offset: number;
  limit: number;
}) {
  const status = (FINDING_STATUSES as readonly string[]).includes(
    f.status ?? "",
  )
    ? (f.status as (typeof FINDING_STATUSES)[number])
    : undefined;
  const rows = await prisma.securityFinding.findMany({
    where: {
      ...(f.repositoryId ? { repositoryId: f.repositoryId } : {}),
      ...(f.scanId
        ? { OR: [{ scanId: f.scanId }, { lastSeenScanId: f.scanId }] }
        : {}),
      ...(f.severity ? { severity: f.severity } : {}),
      ...(status ? { status } : { status: "OPEN" }),
    },
    orderBy: [{ severity: "asc" }, { createdAt: "desc" }],
    skip: f.offset,
    take: f.limit + 1,
    select: {
      id: true,
      title: true,
      severity: true,
      status: true,
      category: true,
      cwe: true,
      tool: true,
      location: true,
      evidence: true,
      recommendation: true,
      triaged: true,
      seenCount: true,
      dueAt: true,
      targetHost: true,
      phase: true,
      createdAt: true,
    },
  });
  return page(
    rows.map((x) => ({
      id: x.id,
      title: x.title,
      severity: x.severity,
      status: x.status,
      category: x.category,
      cwe: x.cwe,
      tool: x.tool,
      phase: x.phase,
      location: maskEvidence(x.location),
      evidence: maskEvidence(x.evidence),
      recommendation: cut(x.recommendation, 600),
      triaged: x.triaged,
      seenCount: x.seenCount,
      targetHost: x.targetHost,
      dueAt: iso(x.dueAt),
      createdAt: iso(x.createdAt),
    })),
    f.offset,
    f.limit,
  );
}

// ------------------------------------------------------------------ provedores e desempenho

export async function providerSummary() {
  const since = new Date(Date.now() - 24 * 3600_000);
  const [sources, health, recent] = await Promise.all([
    keySources(),
    prisma.providerHealth.findMany(),
    prisma.llmCall.groupBy({
      by: ["provider", "status", "errorKind", "errorCause"],
      where: { createdAt: { gte: since }, purpose: { not: "benchmark" } },
      _count: { _all: true },
      _sum: { inputTokens: true, outputTokens: true },
    }),
  ]);
  return ALL_PROVIDERS.map((id) => {
    const def = PROVIDERS[id];
    const h = health.find((x) => x.provider === id) ?? null;
    const rows = recent.filter((x) => x.provider === id);
    const d = providerDiagnostic(
      h,
      rows.map((x) => ({
        status: x.status,
        errorCause: x.errorCause,
        errorKind: x.errorKind,
        count: x._count._all,
        inputTokens: x._sum.inputTokens ?? 0,
        outputTokens: x._sum.outputTokens ?? 0,
      })),
      !!sources[id],
    );
    return {
      id,
      name: def.name,
      kind: def.kind,
      hasKey: !!sources[id],
      state: d.state,
      stateLabel: d.stateLabel,
      lastError: d.lastError
        ? { ...d.lastError, message: cut(d.lastError.message, 300) }
        : null,
      breaker: d.breaker,
      nextAttemptAt: d.nextAttemptAt,
      forecast: d.forecast,
    };
  });
}

export async function performanceSummary(period: Period) {
  const d = await performanceData({ period });
  return {
    period,
    totals: d.totals,
    byModel: d.byModel.slice(0, 15),
    byAgent: d.byAgent.slice(0, 15),
    missions: d.missions
      .slice(0, 15)
      .map((m) => ({
        id: m.id,
        title: m.title,
        status: m.status,
        calls: m.calls,
        costUsd: m.costUsd,
        quotaErrors: m.quotaErrors,
        wallMinutes: Math.round(m.wallMinutes),
      })),
    simulated: d.simulated,
  };
}

export async function recentActivity(f: {
  missionId?: string;
  offset: number;
  limit: number;
}) {
  const rows = await prisma.event.findMany({
    where: f.missionId ? { missionId: f.missionId } : undefined,
    orderBy: { createdAt: "desc" },
    skip: f.offset,
    take: f.limit + 1,
    select: {
      type: true,
      summary: true,
      createdAt: true,
      missionId: true,
      agent: { select: { name: true } },
    },
  });
  return page(
    rows.map((e) => ({
      type: e.type,
      summary: cut(e.summary, 300),
      agent: e.agent?.name ?? null,
      missionId: e.missionId,
      at: iso(e.createdAt),
    })),
    f.offset,
    f.limit,
  );
}
