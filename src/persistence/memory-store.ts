// Implementação em memória do Store. Usada nos testes (sem banco).
import seed from "../../prisma/seed-data.json";
import type {
  AgentProfile,
  AgentStatus,
  ApprovalRecord,
  ApprovalStatus,
  AutonomyLevel,
  MissionRecord,
  TaskRecord,
  ToolInfo,
} from "@/domain/types";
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
import { DEFAULT_MISSION_CEILINGS } from "@/domain/types";

let seq = 0;
const id = (prefix: string) => `${prefix}_${++seq}`;

export class MemoryStore implements Store {
  agents: AgentProfile[];
  tools: ToolInfo[];
  missions = new Map<string, MissionRecord>();
  tasks = new Map<string, TaskRecord>();
  approvals = new Map<string, ApprovalRecord>();
  messages: (NewMessage & { createdAt: Date })[] = [];
  runs: NewRun[] = [];
  events: (NewEvent & { createdAt: Date })[] = [];
  memories: NewMemory[] = [];

  constructor() {
    this.tools = seed.tools.map((t) => ({ ...t, isMock: true }));
    this.agents = seed.agents.map((a) => ({
      id: `agent_${a.slug}`,
      slug: a.slug,
      name: a.name,
      role: a.role,
      specialty: a.specialty,
      description: a.description,
      responsibilities: a.responsibilities,
      model: "mock-1",
      autonomy: a.autonomy as AutonomyLevel,
      status: "ONLINE",
      isOrchestrator: a.isOrchestrator,
      isReviewer: a.isReviewer,
      departmentSlug: a.department,
      tools: [...a.tools],
    }));
  }

  /** Atalho para testes: altera um agente do seed. */
  patchAgent(slug: string, patch: Partial<AgentProfile>) {
    const a = this.agents.find((x) => x.slug === slug);
    if (!a) throw new Error(`agente ${slug} não existe`);
    Object.assign(a, patch);
  }

  async listAgents() {
    return this.agents.map((a) => ({ ...a, tools: [...a.tools] }));
  }
  async listTools() {
    return [...this.tools];
  }
  async setAgentStatus(agentId: string, status: AgentStatus) {
    const a = this.agents.find((x) => x.id === agentId);
    if (a) a.status = status;
  }

  async createMission(input: NewMissionRecord) {
    const m: MissionRecord = {
      id: id("mission"),
      ...DEFAULT_MISSION_CEILINGS,
      sensitive: false,
      ...input,
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      modelMs: 0,
      allowDataUse: false,
      waitReason: null,
      resumeAt: null,
      runnerId: null,
      heartbeatAt: null,
      queuedAt: null,
      recoveries: 0,
      stage: null,
      lastError: null,
      idleWaves: 0,
      lastReviewSig: null,
      status: "DRAFT",
      iterations: 0,
      totalTokens: 0,
      totalCostUsd: 0,
      planSummary: null,
      result: null,
      startedAt: null,
      completedAt: null,
    };
    this.missions.set(m.id, m);
    return { ...m };
  }
  async getMission(mid: string) {
    const m = this.missions.get(mid);
    return m ? { ...m } : null;
  }
  async updateMission(mid: string, patch: MissionPatch) {
    const m = this.missions.get(mid);
    if (!m) throw new Error("missão não encontrada");
    Object.assign(m, patch);
    return { ...m };
  }
  async addMissionUsage(mid: string, u: UsageDelta) {
    const m = this.missions.get(mid);
    if (!m) return;
    m.totalTokens += u.inputTokens + u.outputTokens;
    m.totalCostUsd += u.costUsd;
    m.inputTokens += u.inputTokens;
    m.outputTokens += u.outputTokens;
    m.calls += u.calls;
    m.modelMs += u.modelMs;
  }
  async countAgentRuns(missionId: string, agentId: string) {
    return this.runs.filter((r) => r.missionId === missionId && r.agentId === agentId).length;
  }

  async createTasks(missionId: string, input: NewTaskRecord[]) {
    const byKey = new Map<string, string>();
    for (const t of input) byKey.set(t.key, id("task"));
    const created: TaskRecord[] = input.map((t) => {
      const { dependsOnKeys, ...rest } = t;
      const rec: TaskRecord = {
        ...rest,
        id: byKey.get(t.key)!,
        missionId,
        status: "TODO",
        actionApproved: false,
        attempts: 0,
        output: null,
        reviewNotes: null,
        dependsOn: dependsOnKeys.map((k) => byKey.get(k)!),
      };
      this.tasks.set(rec.id, rec);
      return rec;
    });
    return created.map((t) => ({ ...t }));
  }
  async listTasks(missionId: string) {
    return [...this.tasks.values()]
      .filter((t) => t.missionId === missionId)
      .sort((a, b) => a.order - b.order)
      .map((t) => ({ ...t, dependsOn: [...t.dependsOn] }));
  }
  async getTask(tid: string) {
    const t = this.tasks.get(tid);
    return t ? { ...t } : null;
  }
  async updateTask(tid: string, patch: TaskPatch) {
    const t = this.tasks.get(tid);
    if (!t) throw new Error("tarefa não encontrada");
    Object.assign(t, patch, patch.status === "TODO" ? { claimedBy: null } : {});
    return { ...t };
  }

  async claimTask(tid: string, runnerId: string, attempts: number) {
    const t = this.tasks.get(tid);
    if (!t || t.status !== "TODO") return null;
    const now = new Date();
    Object.assign(t, { status: "IN_PROGRESS", attempts, claimedBy: runnerId, claimedAt: now, heartbeatAt: now });
    return { ...t };
  }
  async claimMission(missionId: string, runnerId: string, staleMs: number) {
    const m = this.missions.get(missionId);
    if (!m || ["COMPLETED", "FAILED", "CANCELLED"].includes(m.status)) return null;
    const now = Date.now();
    const free = !m.runnerId || m.runnerId === runnerId || !m.heartbeatAt || m.heartbeatAt.getTime() < now - staleMs;
    if (!free) return null;
    Object.assign(m, { runnerId, heartbeatAt: new Date(now), queuedAt: null });
    return { ...m };
  }
  async heartbeat(missionId: string, runnerId: string) {
    const now = new Date();
    const m = this.missions.get(missionId);
    if (!m || m.runnerId !== runnerId) return false;
    m.heartbeatAt = now;
    for (const t of this.tasks.values()) if (t.missionId === missionId && (t.status === "IN_PROGRESS" || t.status === "IN_REVIEW")) t.heartbeatAt = now;
    return true;
  }
  async releaseMission(missionId: string, runnerId: string) {
    const m = this.missions.get(missionId);
    if (m && m.runnerId === runnerId) Object.assign(m, { runnerId: null, heartbeatAt: new Date() });
  }
  async closeOpenTasks(missionId: string, reason: string) {
    let n = 0;
    for (const t of this.tasks.values()) {
      if (t.missionId === missionId && ["TODO", "IN_PROGRESS", "IN_REVIEW", "AWAITING_APPROVAL"].includes(t.status)) {
        Object.assign(t, { status: "CANCELLED", claimedBy: null, reviewNotes: [t.reviewNotes, `Encerrada: ${reason}`].filter(Boolean).join("\n") });
        n++;
      }
    }
    return n;
  }

  async addMessage(m: NewMessage) {
    this.messages.push({ ...m, createdAt: new Date() });
  }
  async addRun(r: NewRun) {
    this.runs.push(r);
  }
  async addEvent(e: NewEvent) {
    this.events.push({ ...e, createdAt: new Date() });
  }
  async addMemory(m: NewMemory) {
    this.memories.push(m);
  }

  async createApproval(a: NewApproval) {
    const rec: ApprovalRecord = {
      id: id("approval"),
      missionId: a.missionId,
      taskId: a.taskId ?? null,
      requestedById: a.requestedById ?? null,
      kind: a.kind,
      status: "PENDING",
      title: a.title,
      reason: a.reason,
      payload: a.payload ?? null,
      decisionNote: null,
    };
    this.approvals.set(rec.id, rec);
    return { ...rec };
  }
  async getApproval(aid: string) {
    const a = this.approvals.get(aid);
    return a ? { ...a } : null;
  }
  async listApprovals(filter: { missionId?: string; status?: ApprovalStatus }) {
    return [...this.approvals.values()]
      .filter((a) => (!filter.missionId || a.missionId === filter.missionId) && (!filter.status || a.status === filter.status))
      .map((a) => ({ ...a }));
  }
  async updateApproval(aid: string, patch: ApprovalPatch) {
    const a = this.approvals.get(aid);
    if (!a) throw new Error("aprovação não encontrada");
    const { decidedAt: _ignored, ...rest } = patch;
    Object.assign(a, rest);
    return { ...a };
  }
}
