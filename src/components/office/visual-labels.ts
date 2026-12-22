import type { Visual } from "@/office/state";

export const VISUAL_LABEL: Record<Visual, string> = {
  working: "Trabalhando",
  reviewing: "Revisando",
  waiting_review: "Aguardando revisão",
  awaiting_approval: "Aguardando aprovação",
  error: "Bloqueado",
  done: "Concluiu",
  queued: "Na fila",
  idle: "Aguardando tarefa",
  offline: "Offline",
};

/** Cor do ponto de status e do balão. */
export const VISUAL_TONE: Record<Visual, { dot: string; bubble: string; text: string; bar: string }> = {
  working: { dot: "bg-cyan-400 animate-pulse", bubble: "border-cyan-400/40", text: "text-cyan-200", bar: "from-cyan-400 to-violet-400" },
  reviewing: { dot: "bg-violet-400 animate-pulse", bubble: "border-violet-400/40", text: "text-violet-200", bar: "from-violet-400 to-fuchsia-400" },
  waiting_review: { dot: "bg-violet-300", bubble: "border-violet-300/25", text: "text-violet-200/80", bar: "from-violet-400 to-violet-300" },
  awaiting_approval: { dot: "bg-amber-400 animate-pulse", bubble: "border-amber-400/60", text: "text-amber-200", bar: "from-amber-400 to-amber-300" },
  error: { dot: "bg-rose-400", bubble: "border-rose-400/50", text: "text-rose-200", bar: "from-rose-400 to-rose-300" },
  done: { dot: "bg-emerald-400", bubble: "border-emerald-400/50", text: "text-emerald-200", bar: "from-emerald-400 to-cyan-400" },
  queued: { dot: "bg-slate-300", bubble: "border-white/15", text: "text-slate-300", bar: "from-slate-400 to-slate-300" },
  idle: { dot: "bg-emerald-400/70", bubble: "border-white/10", text: "text-slate-400", bar: "from-slate-500 to-slate-400" },
  offline: { dot: "bg-slate-600", bubble: "border-white/5", text: "text-slate-500", bar: "from-slate-600 to-slate-600" },
};

export const FLOW_LEGEND = [
  { kind: "delegation", label: "Delegação", color: "bg-cyan-400" },
  { kind: "review", label: "Revisão", color: "bg-violet-400" },
  { kind: "approval", label: "Aprovação", color: "bg-amber-400" },
  { kind: "delivery", label: "Entrega", color: "bg-emerald-400" },
] as const;
