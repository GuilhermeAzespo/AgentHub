// Rótulos em português e cores para os estados exibidos na interface.
import type {
  AgentStatus,
  ApprovalKind,
  ApprovalStatus,
  MissionAutonomy,
  MissionStatus,
  TaskStatus,
} from "./types";

export const agentStatusLabel: Record<AgentStatus, string> = {
  ONLINE: "Online",
  WORKING: "Trabalhando",
  WAITING: "Aguardando",
  AWAITING_APPROVAL: "Aguardando aprovação",
  OFFLINE: "Offline",
};

export const agentStatusColor: Record<AgentStatus, string> = {
  ONLINE: "bg-emerald-400",
  WORKING: "bg-cyan-400 animate-pulse",
  WAITING: "bg-slate-400",
  AWAITING_APPROVAL: "bg-amber-400",
  OFFLINE: "bg-slate-600",
};

export const missionStatusLabel: Record<MissionStatus, string> = {
  DRAFT: "Rascunho",
  PLANNING: "Planejando",
  RUNNING: "Em execução",
  AWAITING_APPROVAL: "Aguardando aprovação",
  PAUSED: "Pausada",
  COMPLETED: "Concluída",
  FAILED: "Falhou",
  CANCELLED: "Cancelada",
};

export const missionStatusTone: Record<MissionStatus, string> = {
  DRAFT: "border-slate-500/40 text-slate-300",
  PLANNING: "border-violet-400/50 text-violet-300",
  RUNNING: "border-cyan-400/50 text-cyan-300",
  AWAITING_APPROVAL: "border-amber-400/50 text-amber-300",
  PAUSED: "border-amber-400/50 text-amber-300",
  COMPLETED: "border-emerald-400/50 text-emerald-300",
  FAILED: "border-rose-400/50 text-rose-300",
  CANCELLED: "border-slate-500/40 text-slate-400",
};

export const taskStatusLabel: Record<TaskStatus, string> = {
  TODO: "A fazer",
  IN_PROGRESS: "Fazendo",
  IN_REVIEW: "Em revisão",
  AWAITING_APPROVAL: "Aguardando aprovação",
  DONE: "Concluído",
  FAILED: "Falhou",
  CANCELLED: "Cancelado",
};

export const taskStatusTone: Record<TaskStatus, string> = {
  TODO: "border-slate-500/40 text-slate-300",
  IN_PROGRESS: "border-cyan-400/50 text-cyan-300",
  IN_REVIEW: "border-violet-400/50 text-violet-300",
  AWAITING_APPROVAL: "border-amber-400/50 text-amber-300",
  DONE: "border-emerald-400/50 text-emerald-300",
  FAILED: "border-rose-400/50 text-rose-300",
  CANCELLED: "border-slate-500/40 text-slate-400",
};

export const approvalKindLabel: Record<ApprovalKind, string> = {
  PLAN: "Aprovação do plano",
  SENSITIVE_ACTION: "Ação sensível",
  BUDGET: "Teto de uso atingido",
  ITERATION_LIMIT: "Limite de iterações",
  BLOCKED: "Missão travada",
  MERGE: "Entrega de código",
  SECURITY_FIX: "Correção de segurança",
  PROVIDER: "Provedor de IA",
  NO_PROGRESS: "Sem progresso",
  MCP_REQUEST: "Pedido via MCP",
};

export const approvalStatusLabel: Record<ApprovalStatus, string> = {
  PENDING: "Pendente",
  APPROVED: "Aprovada",
  REJECTED: "Recusada",
};

export const missionAutonomyLabel: Record<MissionAutonomy, string> = {
  RESTRICTED: "Restrita — aprovo o plano antes da execução",
  SUPERVISED: "Supervisionada — só ações sensíveis pedem aprovação",
};

// ---------- entrega de código ----------

export const deliveryStatusLabel: Record<string, string> = {
  IN_PROGRESS: "Em andamento",
  IN_REVIEW: "Aguardando revisão",
  AWAITING_APPROVAL: "Aguardando sua aprovação",
  MERGED: "Mesclada",
  REJECTED: "Rejeitada",
};

export const deliveryStatusTone: Record<string, string> = {
  IN_PROGRESS: "border-cyan-400/40 text-cyan-300",
  IN_REVIEW: "border-violet-400/40 text-violet-300",
  AWAITING_APPROVAL: "border-amber-400/50 bg-amber-400/10 text-amber-300",
  MERGED: "border-emerald-400/40 text-emerald-300",
  REJECTED: "border-rose-400/40 text-rose-300",
};

export const testStatusLabel: Record<string, { label: string; tone: string; icon: string }> = {
  PASSED: { label: "passou", tone: "text-emerald-300", icon: "✓" },
  FAILED: { label: "falhou", tone: "text-rose-300", icon: "✗" },
  TIMEOUT: { label: "tempo esgotado", tone: "text-rose-300", icon: "⏱" },
  SKIPPED: { label: "não executado", tone: "text-slate-400", icon: "⏭" },
};

export const prStatusLabel: Record<string, string> = {
  DRAFT: "Pronto para abrir",
  OPEN: "Aberto",
  MERGED: "Mesclado",
  CLOSED: "Fechado",
  UNAVAILABLE: "Indisponível",
};