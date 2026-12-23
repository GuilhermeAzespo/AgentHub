// Consultas de leitura para as telas (server components).
import { prisma } from "@/persistence/db";
import { deliveryChecklist, deriveMissionLife, type MissionLifeInput } from "@/domain/lifecycle";
import type { ApprovalKind, TaskStatus } from "@/domain/types";
import { isMissionRunning } from "@/orchestrator/engine";

const ACTIVE_MISSION = ["PLANNING", "RUNNING", "AWAITING_APPROVAL", "PAUSED"] as const;
const ACTIVE_TASK = ["IN_PROGRESS", "IN_REVIEW", "AWAITING_APPROVAL"] as const;

export async function pendingApprovalsCount() {
  return prisma.approval.count({ where: { status: "PENDING" } });
}

export async function getDashboard() {
  const [activeMissions, tasksInProgress, workingAgents, cost, pendingApprovals, missions, events, agents, totals] =
    await Promise.all([
      prisma.mission.count({ where: { status: { in: [...ACTIVE_MISSION] } } }),
      prisma.task.count({ where: { status: { in: ["IN_PROGRESS", "IN_REVIEW"] } } }),
      prisma.agent.count({ where: { status: "WORKING" } }),
      prisma.mission.aggregate({ _sum: { totalCostUsd: true, totalTokens: true } }),
      prisma.approval.findMany({
        where: { status: "PENDING" },
        include: { mission: { select: { title: true } } },
        orderBy: { createdAt: "desc" },
        take: 5,
      }),
      prisma.mission.findMany({
        orderBy: { createdAt: "desc" },
        take: 6,
        include: { _count: { select: { tasks: true } }, tasks: { select: { status: true } } },
      }),
      prisma.event.findMany({ orderBy: { createdAt: "desc" }, take: 10, include: { agent: true } }),
      prisma.agent.findMany({
        orderBy: { order: "asc" },
        include: {
          assignedTasks: {
            where: { status: { in: [...ACTIVE_TASK] } },
            select: { title: true, status: true },
            take: 1,
            orderBy: { updatedAt: "desc" },
          },
        },
      }),
      prisma.mission.count(),
    ]);
  return {
    activeMissions,
    tasksInProgress,
    workingAgents,
    totalCostUsd: cost._sum.totalCostUsd ?? 0,
    totalTokens: cost._sum.totalTokens ?? 0,
    pendingApprovals,
    missions,
    events,
    agents,
    totalMissions: totals,
  };
}

export async function getTeam() {
  return prisma.department.findMany({
    orderBy: { order: "asc" },
    include: {
      agents: {
        orderBy: { order: "asc" },
        include: {
          permissions: { include: { tool: true } },
          assignedTasks: {
            where: { status: { in: [...ACTIVE_TASK] } },
            include: { mission: { select: { id: true, title: true } } },
            take: 1,
            orderBy: { updatedAt: "desc" },
          },
          _count: { select: { assignedTasks: { where: { status: "DONE" } } } },
        },
      },
    },
  });
}

export async function listMissions() {
  return prisma.mission.findMany({
    orderBy: { createdAt: "desc" },
    include: { tasks: { select: { status: true } }, _count: { select: { approvals: { where: { status: "PENDING" } } } } },
  });
}

export async function getMissionDetail(id: string) {
  return prisma.mission.findUnique({
    where: { id },
    include: {
      tasks: {
        orderBy: { order: "asc" },
        include: {
          assignee: true,
          reviewer: true,
          dependsOn: { include: { dependsOn: { select: { key: true } } } },
        },
      },
      messages: { orderBy: { createdAt: "asc" }, include: { fromAgent: true, toAgent: true } },
      approvals: { orderBy: { createdAt: "desc" }, include: { requestedBy: true } },
      runs: { orderBy: { startedAt: "asc" }, include: { agent: true } },
      events: { orderBy: { createdAt: "asc" }, include: { agent: true } },
      workspace: { select: { id: true, status: true, _count: { select: { changes: true, commits: true } } } },
    },
  });
}

const TASK_STATUSES = ["TODO", "IN_PROGRESS", "IN_REVIEW", "AWAITING_APPROVAL", "DONE", "FAILED", "CANCELLED"] as const;
type TaskStatusValue = (typeof TASK_STATUSES)[number];

export async function getBoard(filter: { missionId?: string; status?: string; assigneeId?: string } = {}) {
  const status = TASK_STATUSES.includes(filter.status as TaskStatusValue) ? (filter.status as TaskStatusValue) : undefined;
  const [tasks, missions, agents] = await Promise.all([
    prisma.task.findMany({
      where: {
        ...(filter.missionId ? { missionId: filter.missionId } : { mission: { status: { notIn: ["CANCELLED"] } } }),
        ...(status ? { status } : {}),
        ...(filter.assigneeId ? { assigneeId: filter.assigneeId } : {}),
      },
      include: {
        assignee: true,
        mission: {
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
            updatedAt: true,
            approvals: { where: { status: "PENDING" }, select: { kind: true } },
          },
        },
      },
      orderBy: [{ updatedAt: "desc" }],
      take: 300,
    }),
    prisma.mission.findMany({ select: { id: true, title: true, status: true }, orderBy: { createdAt: "desc" }, take: 50 }),
    prisma.agent.findMany({ select: { id: true, name: true, role: true }, orderBy: { order: "asc" } }),
  ]);
  // Estado real da missão de cada tarefa (uma derivação por missão).
  const now = new Date();
  const lifeBy = new Map<string, ReturnType<typeof deriveMissionLife>>();
  for (const t of tasks) {
    if (lifeBy.has(t.mission.id)) continue;
    const siblings = tasks.filter((x) => x.mission.id === t.mission.id).map((x) => ({ status: x.status }));
    lifeBy.set(
      t.mission.id,
      deriveMissionLife({ ...t.mission, pending: t.mission.approvals.map((a) => a.kind), tasks: siblings, runningHere: isMissionRunning(t.mission.id) }, now),
    );
  }
  return { tasks: tasks.map((t) => ({ ...t, missionLife: lifeBy.get(t.mission.id)! })), missions, agents };
}

export async function getApprovals() {
  const include = {
    mission: { select: { id: true, title: true } },
    task: { select: { key: true, title: true } },
    requestedBy: true,
  } as const;
  const [pending, decided] = await Promise.all([
    prisma.approval.findMany({ where: { status: "PENDING" }, include, orderBy: { createdAt: "asc" } }),
    prisma.approval.findMany({ where: { status: { not: "PENDING" } }, include, orderBy: { decidedAt: "desc" }, take: 30 }),
  ]);
  return { pending, decided };
}

// ---------------------------------------------------------------
// Entrega de código
// ---------------------------------------------------------------

export async function getDelivery(missionId: string) {
  return prisma.missionWorkspace.findUnique({
    where: { missionId },
    include: {
      repository: true,
      changes: { orderBy: { path: "asc" }, include: { authorAgent: true } },
      commits: { orderBy: { createdAt: "desc" }, include: { authorAgent: true } },
      testRuns: { orderBy: [{ round: "desc" }, { createdAt: "asc" }], include: { agent: true } },
      artifacts: { orderBy: { kind: "asc" } },
      reviews: { orderBy: { createdAt: "desc" }, include: { reviewer: true } },
      pullRequest: true,
    },
  });
}

/**
 * Entregas com o estado REAL: o status mostrado vem da missão (worker, heartbeat,
 * aprovação pendente) e do conteúdo da entrega, não do campo `status` do
 * workspace, que só muda nas transições de revisão/merge.
 */
export async function listDeliveries() {
  const rows = await prisma.missionWorkspace.findMany({
    orderBy: { updatedAt: "desc" },
    take: 200,
    include: {
      mission: {
        select: {
          id: true,
          title: true,
          status: true,
          totalCostUsd: true,
          provider: true,
          waitReason: true,
          resumeAt: true,
          heartbeatAt: true,
          queuedAt: true,
          runnerId: true,
          stage: true,
          lastError: true,
          updatedAt: true,
          tasks: { select: { status: true } },
          approvals: { where: { status: "PENDING" }, select: { kind: true } },
          events: { orderBy: { createdAt: "desc" }, take: 1, select: { createdAt: true, summary: true } },
        },
      },
      repository: { select: { name: true, kind: true, commands: true } },
      pullRequest: { select: { status: true, number: true, url: true, checksStatus: true, unavailableReason: true } },
      testRuns: { orderBy: [{ round: "desc" }, { createdAt: "asc" }], take: 12, select: { round: true, status: true } },
      reviews: { orderBy: { createdAt: "desc" }, take: 1, select: { verdict: true } },
      securityScans: { where: { trigger: "entrega" }, orderBy: { startedAt: "desc" }, take: 1, select: { status: true, aiStatus: true } },
      _count: { select: { changes: true, commits: true } },
    },
  });
  const now = new Date();
  return rows.map((d) => withDeliveryState(d, now));
}

type DeliveryRow = {
  status: string;
  isSimulated: boolean;
  updatedAt: Date;
  mission: Omit<MissionLifeInput, "pending" | "tasks" | "runningHere" | "workspace"> & {
    id: string;
    tasks: { status: TaskStatus }[];
    approvals: { kind: ApprovalKind }[];
    events: { createdAt: Date; summary: string }[];
  };
  pullRequest: { status: string; url: string | null; unavailableReason: string | null } | null;
  testRuns: { round: number; status: string }[];
  reviews: { verdict: string }[];
  securityScans: { status: string; aiStatus: string }[];
  _count: { changes: number; commits: number };
  repository: { commands: string[] };
};

/** Estado derivado (fonte única: domain/lifecycle) + checklist do que falta. */
export function withDeliveryState<T extends DeliveryRow>(d: T, now = new Date()) {
  const m = d.mission;
  const life = deriveMissionLife(
    {
      ...m,
      pending: m.approvals.map((a) => a.kind),
      runningHere: isMissionRunning(m.id),
      workspace: { status: d.status, changes: d._count.changes, commits: d._count.commits },
    },
    now,
  );
  const round = d.testRuns[0]?.round;
  const scan = d.securityScans[0]?.status;
  const checklist = deliveryChecklist({
    changes: d._count.changes,
    commits: d._count.commits,
    tests: d.testRuns.filter((t) => t.round === round),
    testsUnavailable: d.repository.commands.length === 0 ? "nenhum comando de teste/build cadastrado no projeto" : null,
    reviewApproved: d.reviews[0] ? d.reviews[0].verdict === "APPROVED" : null,
    // Análise de IA pendente nunca conta como "passou" (só aprovação completa ou decisão registrada do usuário).
    security: scan === "PASSED" && d.securityScans[0]?.aiStatus !== "pending" ? "passed" : scan === "BLOCKED" ? "blocked" : scan ? "pending" : d._count.changes > 0 ? "pending" : null,
    pr: d.pullRequest && d.pullRequest.status !== "UNAVAILABLE" ? { status: d.pullRequest.status, url: d.pullRequest.url } : null,
    prUnavailable: d.pullRequest?.status === "UNAVAILABLE" ? d.pullRequest.unavailableReason ?? "GitHub indisponível" : null,
    merged: d.status === "MERGED",
    awaitingMerge: m.approvals.some((a) => a.kind === "MERGE"),
  });
  const last = m.events[0];
  const lastActivity = last && last.createdAt > d.updatedAt ? last : { createdAt: d.updatedAt, summary: "" };
  return { ...d, life, checklist, lastActivity };
}

export async function listRepositories() {
  return prisma.repository.findMany({ orderBy: { createdAt: "desc" }, include: { _count: { select: { workspaces: true } } } });
}

/** Entregas que pedem atenção (revisão da Vera ou decisão do usuário). */
export async function deliveriesNeedingAttention() {
  return prisma.missionWorkspace.count({ where: { status: { in: ["IN_REVIEW", "AWAITING_APPROVAL"] } } }).catch(() => 0);
}

export async function getActivity(missionId?: string) {
  return prisma.event.findMany({
    where: missionId ? { missionId } : undefined,
    orderBy: { createdAt: "desc" },
    take: 300,
    include: { agent: true, mission: { select: { id: true, title: true } } },
  });
}
