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
    },
  });
}

export async function getBoard(missionId?: string) {
  const [tasks, missions] = await Promise.all([
    prisma.task.findMany({
      where: missionId ? { missionId } : { mission: { status: { notIn: ["CANCELLED"] } } },
      include: { assignee: true, mission: { select: { id: true, title: true } } },
      orderBy: [{ updatedAt: "desc" }],
      take: 300,
    }),
    prisma.mission.findMany({ select: { id: true, title: true }, orderBy: { createdAt: "desc" }, take: 50 }),
  ]);
  return { tasks, missions };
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

export async function getActivity(missionId?: string) {
  return prisma.event.findMany({
    where: missionId ? { missionId } : undefined,
    orderBy: { createdAt: "desc" },
    take: 300,
    include: { agent: true, mission: { select: { id: true, title: true } } },
  });
}
