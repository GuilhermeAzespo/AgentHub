// Implementação do Store sobre PostgreSQL via Prisma.
import type { Prisma, PrismaClient } from "@prisma/client";
import type { AgentProfile, ApprovalRecord, MissionRecord, TaskRecord, ToolInfo } from "@/domain/types";
import type {
  ApprovalPatch,
  MissionPatch,
  NewApproval,
  NewEvent,
  NewMemory,
  NewMessage,
  NewMissionRecord,
  NewRun,
  NewTaskRecord,
  Store,
  TaskPatch,
  UsageDelta,
} from "./store";

const taskInclude = { dependsOn: { select: { dependsOnId: true } } } satisfies Prisma.TaskInclude;
type TaskRow = Prisma.TaskGetPayload<{ include: typeof taskInclude }>;

function toTask(row: TaskRow): TaskRecord {
  const { dependsOn, createdAt: _c, updatedAt: _u, startedAt: _s, completedAt: _d, ...rest } = row;
  // claimedBy/claimedAt/heartbeatAt seguem no registro (reivindicação e watchdog)
  return { ...rest, dependsOn: dependsOn.map((d) => d.dependsOnId) };
}

function toMission(row: Prisma.MissionGetPayload<object>): MissionRecord {
  const { createdAt: _c, updatedAt: _u, ...rest } = row;
  return rest;
}

function toApproval(row: Prisma.ApprovalGetPayload<object>): ApprovalRecord {
  return {
    id: row.id,
    missionId: row.missionId,
    taskId: row.taskId,
    requestedById: row.requestedById,
    kind: row.kind,
    status: row.status,
    title: row.title,
    reason: row.reason,
    payload: (row.payload as Record<string, unknown> | null) ?? null,
    decisionNote: row.decisionNote,
  };
}

const json = (v: Record<string, unknown> | null | undefined) =>
  v == null ? undefined : (v as Prisma.InputJsonValue);

export class PrismaStore implements Store {
  constructor(private readonly db: PrismaClient) {}

  async listAgents(): Promise<AgentProfile[]> {
    const rows = await this.db.agent.findMany({
      include: { department: true, permissions: { include: { tool: true } } },
      orderBy: { order: "asc" },
    });
    return rows.map((a) => ({
      id: a.id,
      slug: a.slug,
      name: a.name,
      role: a.role,
      specialty: a.specialty,
      description: a.description,
      responsibilities: a.responsibilities,
      model: a.model,
      autonomy: a.autonomy,
      status: a.status,
      isOrchestrator: a.isOrchestrator,
      isReviewer: a.isReviewer,
      departmentSlug: a.department.slug,
      tools: a.permissions.map((p) => p.tool.slug),
    }));
  }

  async listTools(): Promise<ToolInfo[]> {
    const rows = await this.db.tool.findMany();
    return rows.map(({ slug, name, description, category, sensitive, isMock }) => ({
      slug,
      name,
      description,
      category,
      sensitive,
      isMock,
    }));
  }

  async setAgentStatus(agentId: string, status: AgentProfile["status"]) {
    await this.db.agent.update({ where: { id: agentId }, data: { status } });
  }

  async createMission(input: NewMissionRecord) {
    return toMission(await this.db.mission.create({ data: input }));
  }
  async getMission(id: string) {
    const row = await this.db.mission.findUnique({ where: { id } });
    return row ? toMission(row) : null;
  }
  async updateMission(id: string, patch: MissionPatch) {
    return toMission(await this.db.mission.update({ where: { id }, data: patch }));
  }
  async addMissionUsage(id: string, u: UsageDelta) {
    await this.db.mission.update({
      where: { id },
      data: {
        totalTokens: { increment: u.inputTokens + u.outputTokens },
        totalCostUsd: { increment: u.costUsd },
        inputTokens: { increment: u.inputTokens },
        outputTokens: { increment: u.outputTokens },
        calls: { increment: u.calls },
        modelMs: { increment: u.modelMs },
      },
    });
  }
  async countAgentRuns(missionId: string, agentId: string) {
    return this.db.run.count({ where: { missionId, agentId } });
  }

  async createTasks(missionId: string, tasks: NewTaskRecord[]) {
    return this.db.$transaction(async (tx) => {
      const idByKey = new Map<string, string>();
      for (const t of tasks) {
        const { dependsOnKeys: _d, ...data } = t;
        const row = await tx.task.create({ data: { ...data, missionId } });
        idByKey.set(t.key, row.id);
      }
      const deps = tasks.flatMap((t) =>
        t.dependsOnKeys.map((k) => ({ taskId: idByKey.get(t.key)!, dependsOnId: idByKey.get(k)! })),
      );
      if (deps.length) await tx.taskDependency.createMany({ data: deps });
      const rows = await tx.task.findMany({ where: { missionId }, include: taskInclude, orderBy: { order: "asc" } });
      return rows.map(toTask);
    });
  }
  async listTasks(missionId: string) {
    const rows = await this.db.task.findMany({ where: { missionId }, include: taskInclude, orderBy: { order: "asc" } });
    return rows.map(toTask);
  }
  async getTask(id: string) {
    const row = await this.db.task.findUnique({ where: { id }, include: taskInclude });
    return row ? toTask(row) : null;
  }
  async updateTask(id: string, patch: TaskPatch) {
    const extra: Prisma.TaskUncheckedUpdateInput = {};
    if (patch.status === "IN_PROGRESS") extra.startedAt = new Date();
    if (patch.status === "DONE") extra.completedAt = new Date();
    if (patch.status === "TODO") extra.claimedBy = null; // volta para a fila: ninguém está com ela
    const row = await this.db.task.update({ where: { id }, data: { ...patch, ...extra }, include: taskInclude });
    return toTask(row);
  }

  async claimTask(id: string, runnerId: string, attempts: number) {
    const now = new Date();
    // updateMany com a condição de status = compare-and-set no banco.
    const r = await this.db.task.updateMany({
      where: { id, status: "TODO" },
      data: { status: "IN_PROGRESS", attempts, claimedBy: runnerId, claimedAt: now, startedAt: now, heartbeatAt: now },
    });
    if (r.count !== 1) return null;
    return this.getTask(id);
  }
  // Relógio do banco (em UTC, como o Prisma grava): hosts com relógios diferentes
  // não confundem "sinal velho" com "worker morto".
  async claimMission(missionId: string, runnerId: string, staleMs: number) {
    const rows = await this.db.$queryRaw<{ id: string }[]>`
      UPDATE "Mission"
         SET "runnerId" = ${runnerId}, "heartbeatAt" = (now() AT TIME ZONE 'UTC'), "queuedAt" = NULL, "updatedAt" = (now() AT TIME ZONE 'UTC')
       WHERE "id" = ${missionId}
         AND "status" NOT IN ('COMPLETED', 'FAILED', 'CANCELLED')
         AND ("runnerId" IS NULL OR "runnerId" = ${runnerId} OR "heartbeatAt" IS NULL
              OR "heartbeatAt" < (now() AT TIME ZONE 'UTC') - (${Math.max(1, Math.round(staleMs))}::integer * interval '1 millisecond'))
      RETURNING "id"`;
    return rows.length === 1 ? this.getMission(missionId) : null;
  }
  async heartbeat(missionId: string, runnerId: string) {
    const n = await this.db.$executeRaw`
      UPDATE "Mission" SET "heartbeatAt" = (now() AT TIME ZONE 'UTC') WHERE "id" = ${missionId} AND "runnerId" = ${runnerId}`;
    if (n !== 1) return false;
    await this.db.$executeRaw`
      UPDATE "Task" SET "heartbeatAt" = (now() AT TIME ZONE 'UTC')
       WHERE "missionId" = ${missionId} AND "status" IN ('IN_PROGRESS', 'IN_REVIEW')`;
    return true;
  }
  async releaseMission(missionId: string, runnerId: string) {
    await this.db.$executeRaw`
      UPDATE "Mission" SET "runnerId" = NULL, "heartbeatAt" = (now() AT TIME ZONE 'UTC'), "updatedAt" = (now() AT TIME ZONE 'UTC')
       WHERE "id" = ${missionId} AND "runnerId" = ${runnerId}`;
  }
  async closeOpenTasks(missionId: string, reason: string) {
    const open = await this.db.task.findMany({ where: { missionId, status: { in: ["TODO", "IN_PROGRESS", "IN_REVIEW", "AWAITING_APPROVAL"] } }, select: { id: true, reviewNotes: true } });
    for (const t of open) {
      await this.db.task.update({ where: { id: t.id }, data: { status: "CANCELLED", claimedBy: null, reviewNotes: [t.reviewNotes, `Encerrada: ${reason}`].filter(Boolean).join("\n").slice(-4000) } });
    }
    return open.length;
  }

  async addMessage(m: NewMessage) {
    await this.db.message.create({ data: m });
  }
  async addRun(r: NewRun) {
    await this.db.run.create({ data: r });
  }
  async addEvent(e: NewEvent) {
    await this.db.event.create({ data: { ...e, data: json(e.data) } });
  }
  async addMemory(m: NewMemory) {
    await this.db.memory.create({ data: { ...m, tags: m.tags ?? [] } });
  }

  async createApproval(a: NewApproval) {
    return toApproval(await this.db.approval.create({ data: { ...a, payload: json(a.payload) } }));
  }
  async getApproval(id: string) {
    const row = await this.db.approval.findUnique({ where: { id } });
    return row ? toApproval(row) : null;
  }
  async listApprovals(filter: { missionId?: string; status?: ApprovalRecord["status"] }) {
    const rows = await this.db.approval.findMany({ where: filter, orderBy: { createdAt: "asc" } });
    return rows.map(toApproval);
  }
  async updateApproval(id: string, patch: ApprovalPatch) {
    return toApproval(await this.db.approval.update({ where: { id }, data: patch }));
  }
}
