// Consultas de leitura para as telas (server components).
import { prisma } from "@/persistence/db";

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
      workspace: { select: { id: true, status: true } },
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
      include: { assignee: true, mission: { select: { id: true, title: true } } },
      orderBy: [{ updatedAt: "desc" }],
      take: 300,
    }),
    prisma.mission.findMany({ select: { id: true, title: true, status: true }, orderBy: { createdAt: "desc" }, take: 50 }),
    prisma.agent.findMany({ select: { id: true, name: true, role: true }, orderBy: { order: "asc" } }),
  ]);
  return { tasks, missions, agents };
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

export async function listDeliveries() {
  return prisma.missionWorkspace.findMany({
    orderBy: { updatedAt: "desc" },
    take: 200,
    include: {
      mission: { select: { id: true, title: true, status: true, totalCostUsd: true, provider: true } },
      repository: { select: { name: true, kind: true } },
      pullRequest: { select: { status: true, number: true, url: true, checksStatus: true } },
      testRuns: { orderBy: [{ round: "desc" }, { createdAt: "asc" }], take: 12, select: { round: true, status: true } },
      _count: { select: { changes: true, commits: true } },
    },
  });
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
