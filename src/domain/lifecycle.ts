// Fonte única dos estados de missão, tarefa e entrega. API, worker, Kanban,
// Entregas, escritório e aprovações leem daqui: o que a tela mostra é derivado
// do estado real (status no banco + aprovação pendente + heartbeat do worker +
// conteúdo da entrega), nunca de um texto fixo.
import type { ApprovalKind, MissionStatus, TaskStatus } from "./types";

// ------------------------------------------------------------------ transições

/** Transições válidas de tarefa. Qualquer outra é erro de programação. */
export const TASK_TRANSITIONS: Record<TaskStatus, TaskStatus[]> = {
  TODO: ["IN_PROGRESS", "AWAITING_APPROVAL", "CANCELLED", "FAILED"],
  IN_PROGRESS: ["IN_REVIEW", "TODO", "FAILED", "CANCELLED"],
  IN_REVIEW: ["DONE", "TODO", "FAILED", "CANCELLED"],
  AWAITING_APPROVAL: ["TODO", "CANCELLED"],
  DONE: [],
  FAILED: ["TODO", "CANCELLED"],
  CANCELLED: [],
};

export const MISSION_TRANSITIONS: Record<MissionStatus, MissionStatus[]> = {
  DRAFT: ["PLANNING", "RUNNING", "AWAITING_APPROVAL", "CANCELLED", "FAILED"],
  PLANNING: ["RUNNING", "AWAITING_APPROVAL", "PAUSED", "CANCELLED", "FAILED"],
  RUNNING: ["AWAITING_APPROVAL", "PAUSED", "COMPLETED", "CANCELLED", "FAILED"],
  AWAITING_APPROVAL: ["PAUSED", "RUNNING", "COMPLETED", "CANCELLED", "FAILED"],
  PAUSED: ["RUNNING", "PLANNING", "AWAITING_APPROVAL", "CANCELLED", "FAILED"],
  COMPLETED: [],
  FAILED: [],
  CANCELLED: [],
};

export function canTransitionTask(from: TaskStatus, to: TaskStatus): boolean {
  return from === to || TASK_TRANSITIONS[from].includes(to);
}

export function canTransitionMission(from: MissionStatus, to: MissionStatus): boolean {
  return from === to || MISSION_TRANSITIONS[from].includes(to);
}

export const OPEN_TASK_STATUSES: TaskStatus[] = ["TODO", "IN_PROGRESS", "IN_REVIEW", "AWAITING_APPROVAL"];
export const ACTIVE_MISSION_STATUSES: MissionStatus[] = ["PLANNING", "RUNNING"];

/** Sem heartbeat por mais que isso, a execução é considerada travada (padrão 3 min). */
export function stallMs(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.MISSION_STALL_MINUTES);
  return (Number.isFinite(n) && n >= 1 ? n : 3) * 60_000;
}

// ------------------------------------------------------------------ estado da missão

export type LifecycleKey =
  | "waiting"
  | "queued"
  | "running"
  | "in_review"
  | "awaiting_approval"
  | "paused_limit"
  | "paused_quota"
  | "interrupted"
  | "stalled"
  | "delivered"
  | "completed"
  | "failed"
  | "cancelled";

export type MissionAction = "resume" | "cancel" | "requeue";

export interface MissionLifeInput {
  status: MissionStatus;
  waitReason?: string | null;
  resumeAt?: Date | null;
  heartbeatAt?: Date | null;
  stage?: string | null;
  lastError?: string | null;
  updatedAt?: Date | null;
  /** fila entre hosts: esperando um worker pegar desde */
  queuedAt?: Date | null;
  /** worker (host:pid:sufixo) que está com a missão */
  runnerId?: string | null;
  /** aprovações pendentes da missão */
  pending: ApprovalKind[];
  /** tarefas (só o status) */
  tasks: { status: TaskStatus }[];
  /** este processo está com a missão em memória agora */
  runningHere?: boolean;
  /** entrega de código, se houver */
  workspace?: { status: string; changes: number; commits: number } | null;
}

export interface MissionLife {
  key: LifecycleKey;
  label: string;
  tone: string;
  /** o que está acontecendo / por que parou */
  detail: string;
  /** próxima ação, em linguagem simples */
  next: string;
  actions: MissionAction[];
  /** host do worker que está rodando agora (só quando executando com sinal recente) */
  host?: string | null;
}

/** "host" de um runnerId (host:pid:sufixo). */
export function hostOfRunner(runnerId: string | null | undefined): string | null {
  if (!runnerId) return null;
  const parts = runnerId.split(":");
  return parts.length >= 3 ? parts.slice(0, -2).join(":") : runnerId;
}

const hhmm = (d: Date) => d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });

const TONE: Record<LifecycleKey, string> = {
  waiting: "border-slate-500/40 text-slate-300",
  queued: "border-slate-400/40 text-slate-200",
  running: "border-cyan-400/50 text-cyan-300",
  in_review: "border-violet-400/40 text-violet-300",
  awaiting_approval: "border-amber-400/50 bg-amber-400/10 text-amber-300",
  paused_limit: "border-amber-400/50 bg-amber-400/10 text-amber-300",
  paused_quota: "border-sky-400/40 text-sky-200",
  interrupted: "border-orange-400/50 text-orange-200",
  stalled: "border-rose-400/50 bg-rose-500/10 text-rose-200",
  delivered: "border-emerald-400/40 bg-emerald-400/10 text-emerald-200",
  completed: "border-emerald-400/40 text-emerald-300",
  failed: "border-rose-400/50 text-rose-200",
  cancelled: "border-slate-500/40 text-slate-400",
};

const APPROVAL_WAIT: Partial<Record<ApprovalKind, string>> = {
  PLAN: "o plano espera sua aprovação",
  SENSITIVE_ACTION: "uma ação sensível espera sua aprovação",
  BLOCKED: "a missão travou e espera sua decisão",
  PROVIDER: "decisão sobre o provedor de IA",
  SECURITY_FIX: "a correção de segurança espera sua aprovação para começar",
  MERGE: "a entrega está pronta e espera seu merge",
  ITERATION_LIMIT: "limite de iterações atingido",
  BUDGET: "teto de uso atingido",
  NO_PROGRESS: "a missão parou de avançar (respostas ou erros repetidos)",
  MCP_REQUEST: "um pedido feito via MCP espera sua decisão",
};

function life(key: LifecycleKey, label: string, detail: string, next: string, actions: MissionAction[] = []): MissionLife {
  return { key, label, tone: TONE[key], detail, next, actions };
}

/**
 * Estado real da missão. Regras: missão "executando" precisa ter worker vivo
 * (heartbeat recente) — senão é "travada"; pendência de aprovação manda no
 * rótulo; pausa sempre diz o motivo.
 */
export function deriveMissionLife(m: MissionLifeInput, now = new Date(), staleAfter = stallMs()): MissionLife {
  const open = m.tasks.filter((t) => OPEN_TASK_STATUSES.includes(t.status)).length;
  const failed = m.tasks.filter((t) => t.status === "FAILED").length;
  const doing = m.tasks.filter((t) => t.status === "IN_PROGRESS" || t.status === "IN_REVIEW").length;
  const ws = m.workspace;
  const partial = ws && ws.changes > 0 ? ` A entrega parcial (${ws.changes} arquivo(s), ${ws.commits} commit(s)) continua disponível para revisão.` : "";

  if (m.status === "COMPLETED") return life("completed", "Concluída", ws?.status === "MERGED" ? "Entrega mesclada." : "Missão concluída.", "Nada a fazer.");
  if (m.status === "CANCELLED") return life("cancelled", "Cancelada", `${m.lastError ?? "Cancelada."}${partial}`, partial ? "Revise a entrega parcial, se quiser." : "Nada a fazer.");
  if (m.status === "FAILED") return life("failed", "Falhou", `${m.lastError ?? "A missão foi encerrada sem concluir."}${partial}`, partial ? "Revise a entrega parcial ou crie uma nova missão." : "Crie uma nova missão se ainda precisar.");

  if (m.pending.includes("MERGE")) return life("delivered", "Entregue: aguardando merge", "Diff, testes, revisão e PR prontos para sua decisão.", "Revise a entrega e decida: mesclar, pedir ajustes ou rejeitar.");
  const limit = m.pending.find((k) => k === "ITERATION_LIMIT" || k === "BUDGET" || k === "NO_PROGRESS");
  if (limit) return life("paused_limit", "Pausada por limite", `${APPROVAL_WAIT[limit]}.${partial}`, "Escolha quanto liberar (sempre um valor fechado) ou encerre mantendo o que já foi feito.");
  if (m.pending.length) {
    const k = m.pending[0];
    return life("awaiting_approval", "Aguardando aprovação", `${APPROVAL_WAIT[k] ?? "há uma decisão pendente"}.`, "Decida em Aprovações.", ["cancel"]);
  }

  if (m.status === "AWAITING_APPROVAL") {
    // Estado inconsistente: espera aprovação mas não há nenhuma pendente.
    return life("interrupted", "Parada sem decisão pendente", "A missão diz aguardar aprovação, mas nenhuma está pendente.", "Retome ou cancele.", ["resume", "cancel"]);
  }

  const queued = m.queuedAt ? `Na fila desde ${hhmm(m.queuedAt)}: o próximo worker livre (em qualquer host) pega.` : null;
  if (m.status === "PAUSED") {
    if (m.resumeAt) return life("paused_quota", "Aguardando cota gratuita", m.waitReason ?? "Cota gratuita esgotada.", `Retoma sozinha às ${hhmm(m.resumeAt)}.`, ["resume", "cancel"]);
    if (queued) return life("queued", "Na fila", m.waitReason ? `${m.waitReason} ${queued}` : queued, "Começa sozinha assim que um worker tiver vaga.", ["cancel"]);
    if (m.waitReason) return life("interrupted", "Interrompida", m.waitReason, failed ? "Reenfileire as tarefas que falharam ou cancele." : "Retome ou cancele.", failed ? ["requeue", "cancel"] : ["resume", "cancel"]);
    return life("queued", "Na fila", "Esperando um worker pegar a missão.", "Começa em instantes; se não começar, retome.", ["resume", "cancel"]);
  }

  if (m.status === "DRAFT") {
    if (queued) return life("queued", "Na fila", queued, "Começa sozinha assim que um worker tiver vaga.", ["cancel"]);
    return life("waiting", "Aguardando início", "A missão ainda não foi iniciada.", "Inicie a missão.", ["resume", "cancel"]);
  }

  // PLANNING / RUNNING: precisa de worker vivo.
  const beat = m.heartbeatAt ?? m.updatedAt ?? null;
  const stale = !m.runningHere && (!beat || now.getTime() - beat.getTime() > staleAfter);
  if (stale) {
    const since = beat ? beat.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }) : "desconhecida";
    return life("stalled", "Travada", `Marcada como em execução, mas nenhum worker deu sinal desde ${since}.${m.stage ? ` Última etapa: ${m.stage}.` : ""}`, "Retome (as tarefas voltam para a fila) ou cancele.", ["resume", "cancel"]);
  }
  const host = hostOfRunner(m.runnerId);
  const withHost = (l: MissionLife): MissionLife => ({ ...l, host });
  if (m.status === "PLANNING") return withHost(life("running", "Planejando", m.stage ?? "Atlas e Sofia montam o plano.", "Aguarde o plano.", ["cancel"]));
  if (ws?.status === "IN_REVIEW") return withHost(life("in_review", "Em revisão", m.stage ?? "Vera revisa o código (lint, testes, build e diff).", "Aguarde a revisão.", ["cancel"]));
  const detail = m.stage ?? (doing ? `${doing} tarefa(s) em andamento.` : open ? "Entre uma etapa e outra." : "Finalizando.");
  return withHost(life("running", "Executando", detail, ws && ws.changes === 0 ? "Ainda sem alterações no código: a primeira tarefa está produzindo." : "Aguarde a próxima etapa.", ["cancel"]));
}

// ------------------------------------------------------------------ critério de conclusão da entrega

export interface DeliveryFacts {
  changes: number;
  commits: number;
  /** comandos da última rodada de testes/build */
  tests: { status: string }[];
  /** motivo de não ter testes (ex.: nenhum comando cadastrado) */
  testsUnavailable?: string | null;
  /** última revisão da Vera: null = ainda não revisou */
  reviewApproved: boolean | null;
  /** portão de segurança: null = não se aplica */
  security: "passed" | "blocked" | "pending" | null;
  pr: { status: string; url?: string | null } | null;
  prUnavailable?: string | null;
  merged: boolean;
  awaitingMerge: boolean;
}

export interface DeliveryStep {
  key: "files" | "commits" | "tests" | "review" | "security" | "pr" | "approval";
  label: string;
  done: boolean;
  note: string;
}

/** Etapas para uma entrega estar concluída. A primeira não cumprida é a que falta. */
export function deliveryChecklist(d: DeliveryFacts): { steps: DeliveryStep[]; missing: DeliveryStep | null; complete: boolean } {
  const testsRan = d.tests.length > 0;
  const testsOk = testsRan && d.tests.every((t) => t.status === "PASSED" || t.status === "SKIPPED");
  const steps: DeliveryStep[] = [
    { key: "files", label: "Arquivos alterados", done: d.changes > 0, note: d.changes ? `${d.changes} arquivo(s)` : "nenhuma alteração ainda" },
    { key: "commits", label: "Commits", done: d.commits > 0, note: d.commits ? `${d.commits} commit(s)` : "nenhum commit ainda" },
    {
      key: "tests",
      label: "Testes e build",
      done: testsOk || (!testsRan && !!d.testsUnavailable),
      note: testsRan ? (testsOk ? "passaram" : "falharam") : d.testsUnavailable ? `não rodaram: ${d.testsUnavailable}` : "ainda não rodaram",
    },
    { key: "review", label: "Revisão da Vera", done: d.reviewApproved === true, note: d.reviewApproved === null ? "ainda não revisou" : d.reviewApproved ? "aprovada" : "pediu ajustes" },
  ];
  if (d.security !== null) steps.push({ key: "security", label: "Portão de segurança", done: d.security === "passed", note: { passed: "aprovado", blocked: "bloqueado por crítico/alto", pending: "ainda não rodou" }[d.security] });
  steps.push({ key: "pr", label: "Pull request", done: !!d.pr || !!d.prUnavailable, note: d.pr ? `PR ${d.pr.status.toLowerCase()}` : d.prUnavailable ? `sem PR: ${d.prUnavailable}` : "ainda não criado" });
  steps.push({ key: "approval", label: "Sua aprovação (merge)", done: d.merged, note: d.merged ? "mesclada" : d.awaitingMerge ? "aguardando você" : "ainda não pedida" });
  const missing = steps.find((s) => !s.done) ?? null;
  return { steps, missing, complete: !missing };
}
