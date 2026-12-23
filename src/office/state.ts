// Deriva o estado visual do escritório a partir dos dados REAIS do sistema
// (agentes, tarefas, missões e aprovações). Função pura: a cena só desenha o
// que sai daqui, sem estado paralelo de animação.

export type Visual =
  | "working" // digitando, tela acesa
  | "reviewing" // QA revisando entregas
  | "waiting_review" // entregou e aguarda a revisão
  | "awaiting_approval" // pediu aprovação humana
  | "error" // tarefa falhou / missão travada
  | "done" // concluiu algo há pouco
  | "queued" // tem tarefa na fila (ex.: voltou da revisão)
  | "idle" // sem tarefa
  | "offline";

export type FlowKind = "delegation" | "review" | "approval" | "delivery";

export interface OfficeAgentIn {
  id: string;
  slug: string;
  name: string;
  status: "ONLINE" | "WORKING" | "WAITING" | "AWAITING_APPROVAL" | "OFFLINE";
  isOrchestrator: boolean;
  isReviewer: boolean;
  departmentSlug: string;
}

export interface OfficeTaskIn {
  id: string;
  key: string;
  title: string;
  status: "TODO" | "IN_PROGRESS" | "IN_REVIEW" | "AWAITING_APPROVAL" | "DONE" | "FAILED" | "CANCELLED";
  missionId: string;
  assigneeId: string;
  reviewerId: string | null;
  toolSlug: string | null;
  attempts: number;
  reviewNotes: string | null;
  completedAt: Date | null;
}

export interface OfficeMissionIn {
  id: string;
  title: string;
  status: "DRAFT" | "PLANNING" | "RUNNING" | "AWAITING_APPROVAL" | "PAUSED" | "COMPLETED" | "FAILED" | "CANCELLED";
  completedAt: Date | null;
  totalTasks: number;
  doneTasks: number;
}

export interface OfficeApprovalIn {
  id: string;
  kind: "PLAN" | "SENSITIVE_ACTION" | "BUDGET" | "ITERATION_LIMIT" | "BLOCKED" | "MERGE" | "SECURITY_FIX" | "PROVIDER" | "NO_PROGRESS" | "MCP_REQUEST";
  title: string;
  missionId: string;
  taskId: string | null;
  requestedById: string | null;
}

export interface AgentVisual {
  visual: Visual;
  /** texto do balão de status */
  bubble: string;
  /** 0..1 — progresso da missão em que o agente está envolvido */
  progress: number | null;
  taskId: string | null;
  taskTitle: string | null;
  missionId: string | null;
  missionTitle: string | null;
  /** id da aprovação pendente ligada ao agente (para o link) */
  approvalId: string | null;
  /** participa da missão em execução agora */
  involved: boolean;
}

export interface Flow {
  from: string; // agent id
  to: string; // agent id
  kind: FlowKind;
}

/** Verbo de trabalho por departamento (novos departamentos caem no genérico). */
export const WORK_VERB: Record<string, string> = {
  diretoria: "Coordenando a equipe…",
  projetos: "Organizando o plano…",
  pesquisa: "Analisando fontes…",
  engenharia: "Codificando…",
  dados: "Calculando métricas…",
  qualidade: "Revisando entregas…",
  operacoes: "Executando ação…",
};

const ACTIVE_MISSION = new Set(["PLANNING", "RUNNING", "AWAITING_APPROVAL", "PAUSED"]);
/** Janela em que algo "concluído há pouco" ainda ganha selo de check. */
export const RECENT_MS = 20_000;

export function deriveOffice(input: {
  agents: OfficeAgentIn[];
  tasks: OfficeTaskIn[];
  missions: OfficeMissionIn[];
  approvals: OfficeApprovalIn[];
  now: Date;
}): { agents: Record<string, AgentVisual>; flows: Flow[]; activeMissionIds: string[] } {
  const { agents, tasks, missions, approvals, now } = input;
  const missionById = new Map(missions.map((m) => [m.id, m]));
  const isActive = (missionId: string) => ACTIVE_MISSION.has(missionById.get(missionId)?.status ?? "");
  const progressOf = (missionId: string | null) => {
    const m = missionId ? missionById.get(missionId) : undefined;
    return m && m.totalTasks > 0 ? m.doneTasks / m.totalTasks : null;
  };
  const recent = (d: Date | null) => !!d && now.getTime() - new Date(d).getTime() < RECENT_MS;

  const orchestrator = agents.find((a) => a.isOrchestrator);
  const reviewer = agents.find((a) => a.isReviewer);
  const planner = agents.find((a) => a.departmentSlug === "projetos");
  const activeMissions = missions.filter((m) => ACTIVE_MISSION.has(m.status));
  const liveTasks = tasks.filter((t) => isActive(t.missionId));

  const flows: Flow[] = [];
  const involved = new Set<string>();
  const out: Record<string, AgentVisual> = {};

  const base = (): AgentVisual => ({
    visual: "idle",
    bubble: "Aguardando tarefa",
    progress: null,
    taskId: null,
    taskTitle: null,
    missionId: null,
    missionTitle: null,
    approvalId: null,
    involved: false,
  });

  for (const a of agents) {
    const v = base();
    const verb = WORK_VERB[a.departmentSlug] ?? "Trabalhando…";
    const mine = liveTasks.filter((t) => t.assigneeId === a.id);
    const pick = (status: OfficeTaskIn["status"]) => mine.find((t) => t.status === status);
    const setTask = (t: OfficeTaskIn) => {
      v.taskId = t.id;
      v.taskTitle = t.title;
      v.missionId = t.missionId;
      v.missionTitle = missionById.get(t.missionId)?.title ?? null;
      v.progress = progressOf(t.missionId);
    };
    const myApproval = approvals.find((ap) => ap.requestedById === a.id);

    if (a.status === "OFFLINE") {
      v.visual = "offline";
      v.bubble = "Offline";
    } else if (a.isOrchestrator) {
      const m = activeMissions[0];
      if (myApproval) {
        v.visual = "awaiting_approval";
        v.bubble = `Aguardando sua decisão: ${myApproval.title}`;
        v.approvalId = myApproval.id;
        v.missionId = myApproval.missionId;
      } else if (m) {
        v.visual = "working";
        v.missionId = m.id;
        v.missionTitle = m.title;
        v.progress = progressOf(m.id);
        if (m.status === "PLANNING") v.bubble = `Montando o plano: ${m.title}`;
        else if (m.totalTasks > 0 && m.doneTasks === m.totalTasks) v.bubble = "Consolidando a entrega final…";
        else v.bubble = `Coordenando: ${m.title}`;
      } else {
        const done = missions.find((mm) => mm.status === "COMPLETED" && recent(mm.completedAt));
        if (done) {
          v.visual = "done";
          v.bubble = `Missão entregue: ${done.title}`;
          v.missionId = done.id;
          v.missionTitle = done.title;
          v.progress = 1;
        } else v.bubble = "Aguardando missão";
      }
    } else {
      const inProgress = pick("IN_PROGRESS");
      const reviewing = a.isReviewer ? liveTasks.find((t) => t.status === "IN_REVIEW" && t.reviewerId === a.id) : undefined;
      const awaiting = pick("AWAITING_APPROVAL");
      const failed = pick("FAILED");
      const inReview = pick("IN_REVIEW");
      const requeued = mine.find((t) => t.status === "TODO" && t.attempts > 0);
      const recentDone = tasks.find((t) => t.assigneeId === a.id && t.status === "DONE" && recent(t.completedAt));
      const planning = a.id === planner?.id ? activeMissions.find((m) => m.status === "PLANNING") : undefined;

      if (planning) {
        v.visual = "working";
        v.bubble = `Planejando a missão: ${planning.title}`;
        v.missionId = planning.id;
        v.missionTitle = planning.title;
      } else if (inProgress) {
        setTask(inProgress);
        v.visual = "working";
        v.bubble = `${verb} ${inProgress.title}`;
      } else if (reviewing) {
        setTask(reviewing);
        v.visual = "reviewing";
        v.bubble = `Revisando: ${reviewing.title}`;
      } else if (awaiting) {
        setTask(awaiting);
        v.visual = "awaiting_approval";
        v.bubble = `Aguardando sua aprovação: ${awaiting.title}`;
        v.approvalId = approvals.find((ap) => ap.taskId === awaiting.id)?.id ?? myApproval?.id ?? null;
      } else if (failed) {
        setTask(failed);
        v.visual = "error";
        v.bubble = `Bloqueado: ${failed.reviewNotes ?? failed.title}`;
      } else if (inReview) {
        setTask(inReview);
        v.visual = "waiting_review";
        const rv = agents.find((x) => x.id === inReview.reviewerId);
        v.bubble = `Aguardando revisão${rv ? ` da ${rv.name}` : ""}`;
      } else if (requeued) {
        setTask(requeued);
        v.visual = "queued";
        v.bubble = `Corrigindo após revisão: ${requeued.title}`;
      } else if (recentDone) {
        setTask(recentDone);
        v.visual = "done";
        v.bubble = `Concluiu: ${recentDone.title}`;
      } else if (a.isReviewer && activeMissions.length) {
        v.bubble = "Pronta para revisar";
      }
    }
    out[a.id] = v;
  }

  // Fluxos da rede (Atlas → responsáveis → Vera → Atlas)
  if (orchestrator) {
    for (const m of activeMissions) {
      involved.add(orchestrator.id);
      if (m.status === "PLANNING" && planner) {
        flows.push({ from: orchestrator.id, to: planner.id, kind: "delegation" });
        involved.add(planner.id);
      }
    }
    for (const t of liveTasks) {
      if (t.status === "IN_PROGRESS") flows.push({ from: orchestrator.id, to: t.assigneeId, kind: "delegation" });
      if (t.status === "IN_REVIEW" && t.reviewerId) flows.push({ from: t.assigneeId, to: t.reviewerId, kind: "review" });
      if (t.status === "AWAITING_APPROVAL") flows.push({ from: t.assigneeId, to: orchestrator.id, kind: "approval" });
      if (t.status === "DONE" && recent(t.completedAt) && reviewer) flows.push({ from: reviewer.id, to: orchestrator.id, kind: "delivery" });
      if (t.status !== "CANCELLED") {
        involved.add(t.assigneeId);
        if (t.reviewerId && (t.status === "IN_REVIEW" || t.status === "DONE")) involved.add(t.reviewerId);
      }
    }
  }
  for (const id of involved) if (out[id]) out[id].involved = true;

  // Remove fluxos duplicados e de um agente para ele mesmo.
  const seen = new Set<string>();
  const uniq = flows.filter((f) => {
    const k = `${f.from}>${f.to}:${f.kind}`;
    if (f.from === f.to || seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  return { agents: out, flows: uniq, activeMissionIds: activeMissions.map((m) => m.id) };
}
