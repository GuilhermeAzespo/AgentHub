// Porta de persistência usada pelo orquestrador. Mantém o motor independente
// do banco: PrismaStore em produção, MemoryStore nos testes.
import type {
  AgentProfile,
  AgentStatus,
  ApprovalKind,
  ApprovalRecord,
  ApprovalStatus,
  MemoryScope,
  MessageKind,
  MissionRecord,
  RunKind,
  RunStatus,
  TaskRecord,
  ToolInfo,
} from "@/domain/types";

export interface NewMissionRecord {
  title: string;
  objective: string;
  context: string;
  deadline: Date | null;
  autonomy: MissionRecord["autonomy"];
  costLimitUsd: number;
  tokenLimit: number;
  maxIterations: number;
  provider: string;
}

export interface NewTaskRecord {
  key: string;
  title: string;
  description: string;
  acceptanceCriteria: string;
  order: number;
  priority: number;
  assigneeId: string;
  reviewerId: string | null;
  toolSlug: string | null;
  maxAttempts: number;
  timeoutMs: number;
  /** keys das tarefas (da mesma missão) das quais esta depende */
  dependsOnKeys: string[];
}

export interface NewMessage {
  missionId: string;
  taskId?: string | null;
  fromAgentId?: string | null;
  toAgentId?: string | null;
  kind: MessageKind;
  content: string;
}

export interface NewRun {
  missionId: string;
  taskId?: string | null;
  agentId: string;
  kind: RunKind;
  attempt: number;
  provider: string;
  model: string;
  isMock: boolean;
  status: RunStatus;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  durationMs: number;
  output?: string | null;
  error?: string | null;
  startedAt: Date;
  finishedAt: Date;
}

export interface NewEvent {
  missionId?: string | null;
  taskId?: string | null;
  agentId?: string | null;
  type: string;
  summary: string;
  data?: Record<string, unknown> | null;
}

export interface NewApproval {
  missionId: string;
  taskId?: string | null;
  requestedById?: string | null;
  kind: ApprovalKind;
  title: string;
  reason: string;
  payload?: Record<string, unknown> | null;
}

export interface NewMemory {
  scope: MemoryScope;
  missionId?: string | null;
  agentId?: string | null;
  key: string;
  content: string;
  tags?: string[];
}

export type MissionPatch = Partial<Omit<MissionRecord, "id">>;
export type TaskPatch = Partial<Omit<TaskRecord, "id" | "missionId" | "dependsOn">>;
export type ApprovalPatch = Partial<Pick<ApprovalRecord, "status" | "decisionNote">> & { decidedAt?: Date };

export interface Store {
  listAgents(): Promise<AgentProfile[]>;
  listTools(): Promise<ToolInfo[]>;
  setAgentStatus(agentId: string, status: AgentStatus): Promise<void>;

  createMission(input: NewMissionRecord): Promise<MissionRecord>;
  getMission(id: string): Promise<MissionRecord | null>;
  updateMission(id: string, patch: MissionPatch): Promise<MissionRecord>;
  /** Soma uso de forma atômica (tarefas paralelas chamam ao mesmo tempo). */
  addMissionUsage(id: string, tokens: number, costUsd: number): Promise<void>;

  createTasks(missionId: string, tasks: NewTaskRecord[]): Promise<TaskRecord[]>;
  listTasks(missionId: string): Promise<TaskRecord[]>;
  getTask(id: string): Promise<TaskRecord | null>;
  updateTask(id: string, patch: TaskPatch): Promise<TaskRecord>;

  addMessage(m: NewMessage): Promise<void>;
  addRun(r: NewRun): Promise<void>;
  addEvent(e: NewEvent): Promise<void>;
  addMemory(m: NewMemory): Promise<void>;

  createApproval(a: NewApproval): Promise<ApprovalRecord>;
  getApproval(id: string): Promise<ApprovalRecord | null>;
  listApprovals(filter: { missionId?: string; status?: ApprovalStatus }): Promise<ApprovalRecord[]>;
  updateApproval(id: string, patch: ApprovalPatch): Promise<ApprovalRecord>;
}
