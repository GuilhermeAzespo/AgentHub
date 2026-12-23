// Tipos de domínio do AgentHub. São independentes do Prisma para que o
// orquestrador possa rodar sobre qualquer persistência (Prisma em produção,
// memória nos testes). Os valores dos enums são idênticos aos do schema.

export type AgentStatus = "ONLINE" | "WORKING" | "WAITING" | "AWAITING_APPROVAL" | "OFFLINE";
export type AutonomyLevel = "LOW" | "MEDIUM" | "HIGH";
export type MissionAutonomy = "RESTRICTED" | "SUPERVISED";
export type MissionStatus =
  | "DRAFT"
  | "PLANNING"
  | "RUNNING"
  | "AWAITING_APPROVAL"
  | "PAUSED"
  | "COMPLETED"
  | "FAILED"
  | "CANCELLED";
export type TaskStatus =
  | "TODO"
  | "IN_PROGRESS"
  | "IN_REVIEW"
  | "AWAITING_APPROVAL"
  | "DONE"
  | "FAILED"
  | "CANCELLED";
export type MessageKind = "PLAN" | "DELEGATION" | "PROGRESS" | "RESULT" | "REVIEW" | "SYSTEM" | "FINAL";
export type ApprovalKind = "PLAN" | "SENSITIVE_ACTION" | "BUDGET" | "ITERATION_LIMIT" | "BLOCKED" | "MERGE" | "SECURITY_FIX" | "PROVIDER" | "NO_PROGRESS" | "MCP_REQUEST";
export type ApprovalStatus = "PENDING" | "APPROVED" | "REJECTED";
export type RunKind = "PLAN" | "EXECUTE" | "REVIEW" | "CONSOLIDATE";
export type RunStatus = "SUCCESS" | "FAILED" | "TIMEOUT";
export type MemoryScope = "CORPORATE" | "MISSION" | "AGENT";

export interface AgentProfile {
  id: string;
  slug: string;
  name: string;
  role: string;
  specialty: string;
  description: string;
  responsibilities: string[];
  model: string;
  autonomy: AutonomyLevel;
  status: AgentStatus;
  isOrchestrator: boolean;
  isReviewer: boolean;
  departmentSlug: string;
  /** Slugs das ferramentas que o cargo permite usar. */
  tools: string[];
}

export interface ToolInfo {
  slug: string;
  name: string;
  description: string;
  category: string;
  sensitive: boolean;
  isMock: boolean;
}

export interface MissionRecord {
  id: string;
  title: string;
  objective: string;
  context: string;
  deadline: Date | null;
  autonomy: MissionAutonomy;
  status: MissionStatus;
  costLimitUsd: number;
  tokenLimit: number;
  maxIterations: number;
  iterations: number;
  totalTokens: number;
  totalCostUsd: number;
  provider: string;
  planSummary: string | null;
  result: string | null;
  startedAt: Date | null;
  completedAt: Date | null;
  /** Tetos de uso dos modelos (pausam a missão e pedem decisão). */
  maxCalls: number;
  maxCallsPerAgent: number;
  maxInputTokens: number;
  maxOutputTokens: number;
  maxMinutes: number;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  modelMs: number;
  /** Missão sensível: não vai para provedor gratuito que usa o conteúdo. */
  sensitive: boolean;
  allowDataUse: boolean;
  waitReason: string | null;
  resumeAt: Date | null;
  /** worker que está com a missão agora e o último sinal dele (null = ninguém) */
  runnerId: string | null;
  heartbeatAt: Date | null;
  /** na fila entre hosts desde (null = fora da fila) */
  queuedAt: Date | null;
  /** retomadas automáticas em outro worker depois de queda */
  recoveries: number;
  /** etapa atual, em linguagem simples */
  stage: string | null;
  /** último erro/motivo de parada */
  lastError: string | null;
  /** ondas seguidas sem nenhuma tarefa concluída */
  idleWaves: number;
  /** assinatura dos ajustes pedidos na última revisão de código */
  lastReviewSig: string | null;
}

/** Valores iniciais (conservadores, modelos gratuitos) dos tetos por missão. */
export const DEFAULT_MAX_ITERATIONS = 12;
export const DEFAULT_MISSION_CEILINGS = {
  maxCalls: 40,
  maxCallsPerAgent: 15,
  maxInputTokens: 400_000,
  maxOutputTokens: 100_000,
  maxMinutes: 45,
};

export interface TaskRecord {
  id: string;
  missionId: string;
  key: string;
  title: string;
  description: string;
  acceptanceCriteria: string;
  order: number;
  priority: number;
  status: TaskStatus;
  assigneeId: string;
  reviewerId: string | null;
  toolSlug: string | null;
  actionApproved: boolean;
  attempts: number;
  maxAttempts: number;
  timeoutMs: number;
  output: string | null;
  reviewNotes: string | null;
  /** quem reivindicou a tarefa (worker) e o último sinal */
  claimedBy?: string | null;
  claimedAt?: Date | null;
  heartbeatAt?: Date | null;
  /** sinais de que a tarefa anda em círculo */
  stallCount?: number;
  /** ids das tarefas das quais esta depende */
  dependsOn: string[];
}

export interface ApprovalRecord {
  id: string;
  missionId: string;
  taskId: string | null;
  requestedById: string | null;
  kind: ApprovalKind;
  status: ApprovalStatus;
  title: string;
  reason: string;
  payload: Record<string, unknown> | null;
  decisionNote: string | null;
}

export interface NewMissionInput {
  title: string;
  objective: string;
  context?: string;
  deadline?: Date | null;
  autonomy?: MissionAutonomy;
  costLimitUsd?: number;
  tokenLimit?: number;
  maxIterations?: number;
  sensitive?: boolean;
  ceilings?: Partial<typeof DEFAULT_MISSION_CEILINGS>;
}

/** Tarefa como sai do planejador, antes de ser persistida. */
export interface PlannedTask {
  key: string;
  title: string;
  description: string;
  acceptanceCriteria: string;
  assignee: string; // slug do agente
  dependsOn: string[]; // keys de outras tarefas
  tool?: string | null; // slug da ferramenta
  priority?: number;
}

export interface MissionPlan {
  summary: string;
  tasks: PlannedTask[];
}

export const TERMINAL_MISSION_STATUSES: MissionStatus[] = ["COMPLETED", "FAILED", "CANCELLED"];
/** Estados de tarefa que liberam as dependentes. CANCELLED libera: a recusa de uma ação cancela só ela. */
export const TASK_SATISFIED_STATUSES: TaskStatus[] = ["DONE", "CANCELLED"];
