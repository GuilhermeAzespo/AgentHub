// Motor de orquestração do AgentHub.
//
// Fluxo: planejar (Atlas + Sofia) → [aprovação do plano, se RESTRICTED] →
// ondas de execução (tarefas prontas rodam em paralelo) → revisão (Vera) →
// consolidação (Atlas). Qualquer decisão humana pausa a missão via Approval.
//
// Proteções: limite de iterações (ondas), limite de custo e tokens, timeout por
// chamada, número máximo de tentativas por tarefa e registro de cada tentativa (Run).
import type {
  AgentProfile,
  ApprovalRecord,
  MissionRecord,
  NewMissionInput,
  RunKind,
  TaskRecord,
  ToolInfo,
} from "@/domain/types";
import { DEFAULT_MAX_ITERATIONS, DEFAULT_MISSION_CEILINGS, TASK_SATISFIED_STATUSES, TERMINAL_MISSION_STATUSES } from "@/domain/types";
import { stallMs } from "@/domain/lifecycle";
import { RUNNER_ID } from "@/cluster/identity";
import type { CallMeta, LLMProvider, LLMPurpose } from "@/providers/types";
import { ProviderDecisionError, QuotaExhaustedError } from "@/providers/types";
import type { Store } from "@/persistence/store";
import { getToolExecutor } from "@/tools/executor";
import { MAX_REVIEW_ROUNDS, type CodeDeliveryPort, type WorkspaceInfo } from "@/code/port";
import type { GateVerdict, SecurityPort } from "@/security/port";
import { parseRedTeam, parseTriage, redTeamPrompt, triagePrompt, type GateItem, type RedTeamResult, type TriageResult } from "@/security/ai";
import { ownerFor, SEVERITY_LABEL } from "@/security/types";
import { checkMissionGuards, checkUsageCeilings, MissionPauseError, TimeoutError, withTimeout, type GuardViolation } from "./guards";
import { approvalRequiredForTool, canUseTool } from "./policy";
import { isRepeat, ITERATION_MEANING, limitOptions, noProgressWaves, pickOption, safePatch, signature, STALL_REPEATS, type LimitOption } from "./progress";
import {
  agentSystemPrompt,
  codeReviewPrompt,
  consolidatePrompt,
  executePrompt,
  parseCodeReview,
  parsePlan,
  parseReview,
  planPrompt,
  reviewPrompt,
  validatePlan,
} from "./prompts";

export interface OrchestratorOptions {
  taskTimeoutMs?: number;
  maxAttemptsPerTask?: number;
  defaultCostLimitUsd?: number;
  defaultTokenLimit?: number;
  defaultMaxIterations?: number;
  /** Tetos de uso dos modelos por missão (chamadas, tokens, tempo). */
  defaultCeilings?: Partial<typeof DEFAULT_MISSION_CEILINGS>;
}

/** Validação da saída estruturada por finalidade (reparo + fallback no roteador). */
const VALIDATORS: Partial<Record<LLMPurpose, (text: string) => void>> = {
  plan: (t) => void parsePlan(t),
  review: (t) => void parseReview(t),
  code_review: (t) => void parseCodeReview(t),
  red_team: (t) => void parseRedTeam(t),
  triage: (t) => void parseTriage(t),
};

interface Ctx {
  agents: AgentProfile[];
  byId: Map<string, AgentProfile>;
  bySlug: Map<string, AgentProfile>;
  tools: Map<string, ToolInfo>;
  orchestrator: AgentProfile;
  planner: AgentProfile;
  reviewer: AgentProfile;
}

type CallResult = { ok: true; text: string } | { ok: false; error: string; timeout: boolean };

export type DeliveryAction = "merge" | "changes" | "reject";

export interface DecisionResult {
  approval: ApprovalRecord;
  mission: MissionRecord;
  /** true quando a missão pode voltar a rodar. */
  resume: boolean;
}

/**
 * Uma execução por missão por processo (evita dois "motores" na mesma missão).
 * Fica em globalThis para ser compartilhado entre os bundles das rotas do Next.
 */
const g = globalThis as unknown as { __agenthubInFlight?: Map<string, Promise<MissionRecord>> };
const inFlight = (g.__agenthubInFlight ??= new Map<string, Promise<MissionRecord>>());

export function isMissionRunning(missionId: string): boolean {
  return inFlight.has(missionId);
}

/** Identidade deste processo (worker) nas reivindicações e no heartbeat. */
export { RUNNER_ID };

/** Quantas missões este processo está rodando agora (capacidade da fila). */
export function localRunningCount(): number {
  return inFlight.size;
}

/** Intervalo do sinal de vida enquanto a missão roda (o watchdog considera travada após MISSION_STALL_MINUTES). */
const HEARTBEAT_MS = 15_000;

export class Orchestrator {
  private readonly taskTimeoutMs: number;
  private readonly maxAttempts: number;

  constructor(
    private readonly store: Store,
    private readonly provider: LLMProvider,
    private readonly opts: OrchestratorOptions = {},
    /** Entrega de código (missões com workspace). Opcional: sem ela o fluxo é o de sempre. */
    private readonly code: CodeDeliveryPort | null = null,
    /** Portão de segurança (Rex + Bia) antes da entrega de código. */
    private readonly security: SecurityPort | null = null,
  ) {
    this.taskTimeoutMs = opts.taskTimeoutMs ?? 60_000;
    this.maxAttempts = opts.maxAttemptsPerTask ?? 3;
  }

  // ------------------------------------------------------------------
  // API pública
  // ------------------------------------------------------------------

  async createMission(input: NewMissionInput): Promise<MissionRecord> {
    const mission = await this.store.createMission({
      title: input.title.trim(),
      objective: input.objective.trim(),
      context: input.context?.trim() ?? "",
      deadline: input.deadline ?? null,
      autonomy: input.autonomy ?? "SUPERVISED",
      costLimitUsd: input.costLimitUsd ?? this.opts.defaultCostLimitUsd ?? 1,
      tokenLimit: input.tokenLimit ?? this.opts.defaultTokenLimit ?? 200_000,
      maxIterations: input.maxIterations ?? this.opts.defaultMaxIterations ?? DEFAULT_MAX_ITERATIONS,
      provider: this.provider.id,
      sensitive: !!input.sensitive,
      ...DEFAULT_MISSION_CEILINGS,
      ...this.opts.defaultCeilings,
      ...input.ceilings,
    });
    await this.store.addEvent({
      missionId: mission.id,
      type: "MISSION_CREATED",
      summary: `Missão criada: ${mission.title}`,
      data: { provider: this.provider.id, isMock: this.provider.isMock },
    });
    return mission;
  }

  /** Roda a missão até concluir ou precisar de uma decisão humana. */
  runMission(missionId: string): Promise<MissionRecord> {
    const existing = inFlight.get(missionId);
    if (existing) return existing;
    let timer: ReturnType<typeof setInterval> | null = null;
    // O heartbeat só começa depois que drive() confirmou que a missão é deste worker
    // (senão um segundo processo "roubaria" a missão de uma réplica viva).
    let warned = false;
    const own = () => {
      timer = setInterval(
        () =>
          void this.store
            .heartbeat(missionId, RUNNER_ID)
            .then((mine) => {
              // Outro host assumiu (este ficou sem sinal por tempo demais): o laço para na próxima onda.
              if (!mine && !warned) {
                warned = true;
                console.warn(`[orquestrador] missão ${missionId}: outro worker assumiu; este para na próxima etapa.`);
              }
            })
            .catch(() => undefined),
        HEARTBEAT_MS,
      );
      (timer as { unref?: () => void }).unref?.();
    };
    const p = this.drive(missionId, own).finally(async () => {
      if (!timer) return void inFlight.delete(missionId);
      clearInterval(timer);
      inFlight.delete(missionId);
      // Larga a missão (só se ainda for deste worker): sem worker, a tela não pode dizer "executando".
      await this.store.releaseMission(missionId, RUNNER_ID).catch(() => undefined);
    });
    inFlight.set(missionId, p);
    return p;
  }

  /** Cancela a missão: recusa as pendências, fecha as tarefas abertas e registra quem cancelou. */
  async cancelMission(missionId: string, by: string): Promise<MissionRecord> {
    const m = await this.store.getMission(missionId);
    if (!m) throw new Error("Missão não encontrada");
    if (TERMINAL_MISSION_STATUSES.includes(m.status)) throw new Error("A missão já foi encerrada");
    for (const a of await this.store.listApprovals({ missionId, status: "PENDING" })) {
      await this.store.updateApproval(a.id, { status: "REJECTED", decisionNote: "Missão cancelada", decidedAt: new Date() });
    }
    // O loop do orquestrador relê o status antes de cada onda e para ao ver CANCELLED.
    return this.endMission(missionId, "CANCELLED", `Missão cancelada por ${by}.`);
  }

  /**
   * Pausa pedida pelo usuário: o loop relê o status a cada onda e para ao ver PAUSED.
   * Sem resumeAt, nada retoma sozinho; "Retomar" (runMission) continua de onde parou.
   */
  async pauseByUser(missionId: string, by: string, note?: string): Promise<MissionRecord> {
    const m = await this.store.getMission(missionId);
    if (!m) throw new Error("Missão não encontrada");
    if (TERMINAL_MISSION_STATUSES.includes(m.status)) throw new Error("A missão já foi encerrada");
    if (m.status === "PAUSED" && !m.resumeAt) return m;
    const why = `Pausada por ${by}${note?.trim() ? `: ${note.trim()}` : ""}. Retome para continuar de onde parou.`.slice(0, 500);
    // Sai da fila também: nenhum host pega uma missão que você pausou.
    const updated = await this.store.updateMission(missionId, { status: "PAUSED", waitReason: why, resumeAt: null, queuedAt: null });
    await this.store.addEvent({ missionId, type: "MISSION_PAUSED", summary: why, data: { by } });
    return updated;
  }

  /**
   * Reenfileira: tarefas que falharam (e as que ficaram "Fazendo" sem worker)
   * voltam para "A fazer" com tentativas zeradas; a missão fica pronta para retomar.
   */
  async requeueMission(missionId: string, by: string): Promise<{ requeued: number }> {
    const m = await this.store.getMission(missionId);
    if (!m) throw new Error("Missão não encontrada");
    if (TERMINAL_MISSION_STATUSES.includes(m.status)) throw new Error("A missão já foi encerrada");
    if (isMissionRunning(missionId)) throw new Error("A missão está rodando agora.");
    if (m.runnerId && m.runnerId !== RUNNER_ID && m.heartbeatAt && Date.now() - m.heartbeatAt.getTime() < stallMs()) {
      throw new Error("A missão está rodando agora em outro worker.");
    }
    let n = 0;
    for (const t of await this.store.listTasks(missionId)) {
      if (t.status === "FAILED" || t.status === "IN_PROGRESS" || t.status === "IN_REVIEW") {
        await this.store.updateTask(t.id, { status: "TODO", attempts: 0 });
        n++;
      }
    }
    const pending = await this.store.listApprovals({ missionId, status: "PENDING" });
    for (const a of pending.filter((x) => x.kind === "BLOCKED")) await this.store.updateApproval(a.id, { status: "APPROVED", decisionNote: `Reenfileirada por ${by}`, decidedAt: new Date() });
    await this.store.updateMission(missionId, { status: "PAUSED", waitReason: null, resumeAt: null, lastError: null });
    await this.store.addEvent({ missionId, type: "MISSION_REQUEUED", summary: `${by} reenfileirou ${n} tarefa(s).`, data: { by, tasks: n } });
    return { requeued: n };
  }

  /** Registra a decisão do usuário. Não retoma sozinho: chame runMission se resume=true. */
  async decideApproval(
    approvalId: string,
    decision: "APPROVED" | "REJECTED",
    note?: string,
    /** quem decidiu (e-mail do usuário), registrado na atividade */
    actor?: string,
    /** só para entregas de código (MERGE) */
    opts: { action?: DeliveryAction; acceptRisk?: boolean; option?: "small" | "large" } = {},
  ): Promise<DecisionResult> {
    const approval = await this.store.getApproval(approvalId);
    if (!approval) throw new Error("Aprovação não encontrada");
    if (approval.status !== "PENDING") throw new Error("Esta aprovação já foi decidida");
    if (approval.kind === "MERGE") return this.decideDelivery(approval, decision, note, actor, opts);
    const missionId = approval.missionId;
    const approved = decision === "APPROVED";
    const p = approval.payload ?? {};
    // Aprovações de limite com opções fechadas: aplica exatamente a opção escolhida.
    const chosen: LimitOption | null = approved ? pickOption(p.options, opts.option) : null;
    const cleanNote = note?.trim() || null;
    const updated = await this.store.updateApproval(approvalId, {
      status: decision,
      decisionNote: [chosen ? `Liberado: ${chosen.label}.` : null, cleanNote].filter(Boolean).join(" ") || null,
      decidedAt: new Date(),
    });
    let failMission: string | null = null;
    const keepPartial = (what: string) =>
      this.endMission(missionId, "CANCELLED", `${what}${actor ? ` por ${actor}` : ""}. O trabalho feito até aqui continua disponível (entrega parcial).`);

    if (chosen && ["ITERATION_LIMIT", "BUDGET", "NO_PROGRESS", "BLOCKED"].includes(approval.kind)) {
      await this.store.updateMission(missionId, { ...safePatch(chosen.patch), idleWaves: 0, lastError: null, ...(approval.kind === "NO_PROGRESS" ? { lastReviewSig: null } : {}) });
      if (approval.kind === "NO_PROGRESS" || approval.kind === "BLOCKED") {
        const retries = Math.max(1, Math.min(3, Number(chosen.retries) || 1));
        const stuckIds = new Set(Array.isArray(p.stuckTasks) ? (p.stuckTasks as string[]) : []);
        for (const t of await this.store.listTasks(missionId)) {
          const stuck = stuckIds.has(t.id) || t.status === "FAILED" || (t.stallCount ?? 0) > 0;
          if (!stuck || t.status === "DONE" || t.status === "CANCELLED") continue;
          await this.store.updateTask(t.id, {
            status: t.status === "AWAITING_APPROVAL" ? t.status : "TODO",
            attempts: Math.max(0, t.maxAttempts - retries),
            stallCount: 0,
            ...(cleanNote ? { reviewNotes: [t.reviewNotes, `Orientação do usuário: ${cleanNote}`].filter(Boolean).join("\n").slice(-4000) } : {}),
          });
        }
        if (approval.kind === "NO_PROGRESS" && p.source === "code_review") {
          const ctx = await this.loadContext();
          await this.createFixTask(missionId, ctx, [`Ajustes que a Vera pediu de novo:`, String(p.requested ?? ""), cleanNote ? `Orientação do usuário: ${cleanNote}` : ""].filter(Boolean).join("\n"), "revisão repetida");
        }
      }
      await this.store.addEvent({ missionId, type: "LIMIT_RAISED", summary: `${actor ?? "Usuário"} liberou: ${chosen.label}.`, data: { kind: approval.kind, option: chosen.key, patch: chosen.patch } });
    } else if (!approved && ["ITERATION_LIMIT", "BUDGET", "NO_PROGRESS"].includes(approval.kind) && Array.isArray(p.options)) {
      await keepPartial(approval.kind === "NO_PROGRESS" ? "Missão encerrada sem progresso" : "Missão encerrada no limite");
    } else
    switch (approval.kind) {
      case "PLAN":
        if (!approved) await this.endMission(missionId, "CANCELLED", "Plano recusado pelo usuário.");
        break;
      case "SENSITIVE_ACTION":
        if (approval.taskId) {
          const task = await this.store.getTask(approval.taskId);
          if (task) {
            await this.store.updateTask(task.id, approved ? { status: "TODO", actionApproved: true } : { status: "CANCELLED" });
            await this.store.setAgentStatus(task.assigneeId, "ONLINE");
            await this.store.addMessage({
              missionId,
              taskId: task.id,
              toAgentId: task.assigneeId,
              kind: "SYSTEM",
              content: approved
                ? `Usuário aprovou a ação de "${task.title}".`
                : `Usuário recusou a ação de "${task.title}". Tarefa cancelada.${note ? ` Motivo: ${note}` : ""}`,
            });
          }
        }
        break;
      case "BUDGET":
        if (approved) {
          // Aplica só os limites sugeridos nesta aprovação (custo/tokens ou um teto de uso).
          const patch: Record<string, number> = {};
          const map: [string, string][] = [
            ["suggestedCostLimitUsd", "costLimitUsd"],
            ["suggestedTokenLimit", "tokenLimit"],
            ["suggestedMaxCalls", "maxCalls"],
            ["suggestedMaxCallsPerAgent", "maxCallsPerAgent"],
            ["suggestedMaxInputTokens", "maxInputTokens"],
            ["suggestedMaxOutputTokens", "maxOutputTokens"],
            ["suggestedMaxMinutes", "maxMinutes"],
          ];
          for (const [from, to] of map) if (p[from] !== undefined && Number.isFinite(Number(p[from]))) patch[to] = Number(p[from]);
          await this.store.updateMission(missionId, patch);
        } else failMission = "Usuário não autorizou aumento de orçamento.";
        break;
      case "PROVIDER":
        if (approved) {
          // Sensível: libera provedor com uso de dados só nesta missão. Chave/cota: tenta de novo.
          if (p.reason === "sensitive") await this.store.updateMission(missionId, { allowDataUse: true });
          this.provider.release?.(typeof p.provider === "string" ? p.provider : null);
          await this.store.updateMission(missionId, { waitReason: null, resumeAt: null });
        } else {
          await this.store.updateMission(missionId, { waitReason: null, resumeAt: null });
          await this.endMission(missionId, "CANCELLED", "Missão encerrada pelo usuário na decisão sobre o provedor de IA.");
        }
        break;
      case "ITERATION_LIMIT":
        if (approved) {
          await this.store.updateMission(missionId, { maxIterations: Number(p.suggestedMaxIterations) });
        } else failMission = "Usuário não autorizou mais iterações.";
        break;
      case "BLOCKED":
        // (aprovações antigas, sem opções fechadas)
        if (approved) {
          for (const t of await this.store.listTasks(missionId)) {
            if (t.status === "FAILED") await this.store.updateTask(t.id, { status: "TODO", attempts: Math.max(0, t.maxAttempts - 1), stallCount: 0 });
          }
        } else failMission = "Usuário encerrou a missão travada. O trabalho feito até aqui continua disponível.";
        break;
      case "SECURITY_FIX":
        // Aprovar: a rota cria o workspace e a missão roda a tarefa de correção já criada.
        if (!approved) await this.endMission(missionId, "CANCELLED", "Correção de segurança recusada: os achados continuam abertos no painel de Segurança.");
        break;
    }

    if (failMission) await this.endMission(missionId, "FAILED", failMission);

    await this.store.addEvent({
      missionId,
      taskId: approval.taskId,
      type: "APPROVAL_DECIDED",
      summary: `${approved ? "Aprovado" : "Recusado"}${actor ? ` por ${actor}` : ""}: ${approval.title}`,
      data: { kind: approval.kind, note: note ?? null, by: actor ?? null },
    });

    let mission = (await this.store.getMission(missionId))!;
    const stillPending = await this.store.listApprovals({ missionId, status: "PENDING" });
    // Pedido via MCP: só registra a decisão. Retoma apenas se a missão parou esperando
    // por ele (nunca desfaz uma pausa feita pelo usuário).
    if (approval.kind === "MCP_REQUEST" && mission.status !== "AWAITING_APPROVAL") return { approval: updated, mission, resume: false };
    const resume = !TERMINAL_MISSION_STATUSES.includes(mission.status) && stillPending.length === 0;
    if (resume) mission = await this.store.updateMission(missionId, { status: "PAUSED" });
    return { approval: updated, mission, resume };
  }

  /**
   * Aprovar e mesclar | Pedir ajustes (vira tarefa) | Rejeitar entrega.
   * Merge só com testes passando ou com aceite explícito do risco.
   */
  private async decideDelivery(
    approval: ApprovalRecord,
    decision: "APPROVED" | "REJECTED",
    note: string | undefined,
    actor: string | undefined,
    opts: { action?: DeliveryAction; acceptRisk?: boolean },
  ): Promise<DecisionResult> {
    if (!this.code) throw new Error("Entrega de código indisponível neste servidor.");
    const missionId = approval.missionId;
    const action: DeliveryAction = opts.action ?? (decision === "APPROVED" ? "merge" : "reject");
    const p = approval.payload ?? {};
    const cleanNote = note?.trim() || null;
    const who = actor ?? "usuário";

    if (action === "merge") {
      if (p.blocked) throw new Error(`A entrega está bloqueada: ${String(p.blocked)}`);
      if (this.security) {
        // Regra do portão: crítico/alto aberto (ou aceite de risco vencido) bloqueia o merge.
        const gate = await this.security.gateStatus(missionId);
        if (!gate.blocking.length && gate.aiPending) {
          throw new Error(
            `Portão de segurança: ${gate.aiPending} Abra a execução em Segurança para tentar a análise de novo ou decidir seguir só com a análise determinística (a decisão fica registrada).`,
          );
        }
        if (gate.blocking.length) {
          throw new Error(
            `Portão de segurança: ${gate.blocking.length} achado(s) crítico/alto aberto(s) (${gate.blocking
              .slice(0, 3)
              .map((b) => b.title)
              .join("; ")}). Corrija e passe no reteste, ou registre o aceite de risco (justificativa + data de expiração) na aba Segurança.`,
          );
        }
      }
      if (!p.testsPassing && !opts.acceptRisk) {
        throw new Error("Os testes não passaram (ou não rodaram). Para mesclar mesmo assim, marque o aceite do risco.");
      }
      // Merge primeiro: se o GitHub recusar, a aprovação continua pendente.
      const { detail } = await this.code.merge({ missionId, actor: who, note: cleanNote, acceptRisk: !p.testsPassing && !!opts.acceptRisk });
      const updated = await this.store.updateApproval(approval.id, {
        status: "APPROVED",
        decisionNote: [!p.testsPassing ? "Risco aceito: testes não passaram." : null, cleanNote].filter(Boolean).join(" ") || null,
        decidedAt: new Date(),
      });
      await this.store.addEvent({
        missionId,
        type: "DELIVERY_MERGED",
        summary: `Entrega aprovada por ${who}. ${detail}`,
        data: { by: who, note: cleanNote, acceptRisk: !p.testsPassing && !!opts.acceptRisk },
      });
      if (this.security) await this.security.afterMerge(missionId).catch(() => null);
      const mission = await this.store.updateMission(missionId, { status: "COMPLETED", completedAt: new Date() });
      return { approval: updated, mission, resume: false };
    }

    if (action === "changes") {
      if (!cleanNote || cleanNote.length < 3) throw new Error("Descreva os ajustes que você quer (o comentário vira a tarefa do Kai).");
      const updated = await this.store.updateApproval(approval.id, { status: "REJECTED", decisionNote: `Ajustes pedidos: ${cleanNote}`, decidedAt: new Date() });
      await this.code.requestChanges({ missionId, actor: who, note: cleanNote });
      const ctx = await this.loadContext();
      await this.createFixTask(missionId, ctx, `Ajustes pedidos por ${who}:\n${cleanNote}`, "pedido do usuário");
      await this.store.addEvent({ missionId, type: "DELIVERY_CHANGES_REQUESTED", summary: `${who} pediu ajustes na entrega: ${cleanNote}`, data: { by: who } });
      const mission = await this.store.updateMission(missionId, { status: "PAUSED" });
      return { approval: updated, mission, resume: true };
    }

    const updated = await this.store.updateApproval(approval.id, { status: "REJECTED", decisionNote: cleanNote, decidedAt: new Date() });
    await this.code.reject({ missionId, actor: who, note: cleanNote });
    await this.store.addEvent({ missionId, type: "DELIVERY_REJECTED", summary: `Entrega rejeitada por ${who}${cleanNote ? `: ${cleanNote}` : "."}`, data: { by: who } });
    const mission = await this.endMission(missionId, "CANCELLED", `Entrega rejeitada por ${who}.`, false);
    return { approval: updated, mission, resume: false };
  }

  // ------------------------------------------------------------------
  // Loop principal
  // ------------------------------------------------------------------

  private async drive(missionId: string, own: () => void = () => undefined): Promise<MissionRecord> {
    let mission = await this.store.getMission(missionId);
    if (!mission) throw new Error("Missão não encontrada");
    if (TERMINAL_MISSION_STATUSES.includes(mission.status)) return mission;

    // Reivindicação atômica no banco: se outro worker (outro host) com sinal
    // recente está com ela, não roda duas vezes — nem quando dois hosts recebem
    // "Retomar" no mesmo instante.
    const staleAfter = stallMs();
    const claimed = await this.store.claimMission(missionId, RUNNER_ID, staleAfter);
    if (!claimed) return (await this.store.getMission(missionId)) ?? mission;
    mission = claimed;
    // Tarefas "Fazendo/Em revisão" sem worker vivo são órfãs (reinício, queda): voltam para a fila.
    for (const t of await this.store.listTasks(missionId)) {
      if ((t.status === "IN_PROGRESS" || t.status === "IN_REVIEW") && (t.claimedBy !== RUNNER_ID || !t.heartbeatAt || Date.now() - t.heartbeatAt.getTime() > staleAfter)) {
        await this.store.updateTask(t.id, { status: "TODO", attempts: Math.max(0, t.attempts - 1) });
        await this.store.addEvent({ missionId, taskId: t.id, type: "TASK_REQUEUED", summary: `"${t.title}" estava em andamento sem worker ativo e voltou para a fila.` });
      }
    }
    own();

    try {
      const ctx = await this.loadContext();

      const pending = await this.store.listApprovals({ missionId, status: "PENDING" });
      if (pending.some((a) => a.kind !== "SENSITIVE_ACTION")) {
        return this.store.updateMission(missionId, { status: "AWAITING_APPROVAL" });
      }

      let tasks = await this.store.listTasks(missionId);
      if (tasks.length === 0) {
        const planned = await this.plan(mission, ctx);
        if (!planned) return (await this.store.getMission(missionId))!;
        if (mission.autonomy === "RESTRICTED") {
          await this.store.createApproval({
            missionId,
            requestedById: ctx.orchestrator.id,
            kind: "PLAN",
            title: `Aprovar plano da missão "${mission.title}"`,
            reason: "A missão foi criada com autonomia restrita: o plano precisa de aprovação antes da execução.",
            payload: { summary: planned.summary, tasks: planned.tasks.length },
          });
          await this.store.addEvent({ missionId, type: "APPROVAL_REQUESTED", summary: "Plano aguardando aprovação do usuário." });
          return this.store.updateMission(missionId, { status: "AWAITING_APPROVAL" });
        }
      }

      mission = await this.store.updateMission(missionId, {
        status: "RUNNING",
        startedAt: mission.startedAt ?? new Date(),
        waitReason: null,
        resumeAt: null,
        lastError: null,
      });

      for (;;) {
        mission = (await this.store.getMission(missionId))!;
        if (mission.status !== "RUNNING") return mission; // cancelada/alterada por fora
        // Outro host assumiu a missão (este ficou sem sinal): para sem mexer em nada.
        if (mission.runnerId !== RUNNER_ID) return mission;

        const violation = checkMissionGuards(mission);
        if (violation) return this.raiseGuard(mission, violation, ctx);

        tasks = await this.store.listTasks(missionId);
        const ready = readyTasks(tasks);

        if (ready.length === 0) {
          if (tasks.every((t) => TASK_SATISFIED_STATUSES.includes(t.status))) {
            const ws = this.code ? await this.code.getWorkspace(missionId) : null;
            if (!ws) return this.consolidate(mission, tasks, ctx);
            const done = await this.finishCode(mission, tasks, ctx, ws);
            if (done) return done;
            continue; // a revisão devolveu: há tarefa de correção pronta
          }
          if (tasks.some((t) => t.status === "AWAITING_APPROVAL")) {
            await this.store.addEvent({ missionId, type: "MISSION_WAITING", summary: "Missão aguardando aprovação do usuário." });
            return this.store.updateMission(missionId, { status: "AWAITING_APPROVAL" });
          }
          const failed = tasks.filter((t) => t.status === "FAILED");
          return this.block(
            mission,
            ctx,
            failed.length
              ? `Tarefas falharam após o máximo de tentativas: ${failed.map((t) => t.title).join(", ")}.`
              : "Nenhuma tarefa pode avançar (dependências não satisfeitas).",
          );
        }

        mission = await this.store.updateMission(missionId, { iterations: mission.iterations + 1 });
        await this.store.addEvent({
          missionId,
          type: "WAVE_STARTED",
          summary: `Iteração ${mission.iterations}: ${ready.length} tarefa(s) em ${ready.length > 1 ? "paralelo" : "execução"}.`,
          data: { tasks: ready.map((t) => t.key) },
        });
        // Tarefas prontas são independentes entre si: rodam em paralelo. Todas
        // terminam antes de tratar uma pausa (cota/decisão/teto), sem corrida.
        const doneBefore = tasks.filter((t) => t.status === "DONE").length;
        const results = await Promise.allSettled(ready.map((t) => this.executeTask(mission!, t, tasks, ctx)));
        const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected").map((r) => r.reason);
        if (rejected.length) throw rejected.find((e) => e instanceof MissionPauseError) ?? rejected[0];

        // Detecção de falta de progresso: pausa ANTES do teto, com opções fechadas.
        const after = await this.store.listTasks(missionId);
        const progressed = after.filter((t) => t.status === "DONE").length > doneBefore || after.length > tasks.length;
        const fresh = (await this.store.getMission(missionId))!;
        if (fresh.status !== "RUNNING") continue;
        const idleWaves = progressed ? 0 : fresh.idleWaves + 1;
        if (idleWaves !== fresh.idleWaves) await this.store.updateMission(missionId, { idleWaves });
        const looping = after.filter((t) => (t.stallCount ?? 0) >= STALL_REPEATS && t.status !== "DONE" && t.status !== "CANCELLED");
        if (looping.length) {
          return this.raiseNoProgress(
            missionId,
            ctx,
            `${looping.map((t) => `"${t.title}"`).join(", ")} ${looping.length > 1 ? "estão" : "está"} andando em círculo: a mesma entrega ou a mesma devolução da revisão se repetiu.`,
            looping,
          );
        }
        // Só quando o laço continuaria (há tarefa pronta); sem nenhuma, o caminho é o bloqueio com o motivo real.
        if (idleWaves >= noProgressWaves() && readyTasks(after).length > 0) {
          const open = after.filter((t) => t.status === "TODO" || t.status === "FAILED");
          return this.raiseNoProgress(missionId, ctx, `${idleWaves} iterações seguidas sem nenhuma tarefa concluída.`, open);
        }
      }
    } catch (err) {
      if (err instanceof MissionPauseError) return this.pauseMission(missionId, err);
      const msg = err instanceof Error ? err.message : String(err);
      const ctx = await this.loadContext().catch(() => null);
      if (ctx) return this.block(mission, ctx, `Erro inesperado no orquestrador: ${msg}`);
      throw err;
    }
  }

  // ------------------------------------------------------------------
  // Etapas
  // ------------------------------------------------------------------

  private async plan(mission: MissionRecord, ctx: Ctx) {
    await this.store.updateMission(mission.id, { status: "PLANNING", stage: `${ctx.planner.name} montando o plano` });
    await this.store.addEvent({
      missionId: mission.id,
      agentId: ctx.orchestrator.id,
      type: "MISSION_PLANNING",
      summary: `${ctx.orchestrator.name} pediu a ${ctx.planner.name} o plano da missão.`,
    });
    await this.store.addMessage({
      missionId: mission.id,
      fromAgentId: ctx.orchestrator.id,
      toAgentId: ctx.planner.id,
      kind: "DELEGATION",
      content: `${ctx.planner.name}, quebre a missão "${mission.title}" em tarefas com responsáveis, dependências e critérios de aceite.`,
    });

    const hasWorkspace = this.code ? (await this.code.getWorkspace(mission.id)) !== null : false;
    const res = await this.call({
      mission,
      agent: ctx.planner,
      kind: "PLAN",
      purpose: "plan",
      attempt: 1,
      prompt: planPrompt(mission, ctx.agents, [...ctx.tools.values()], hasWorkspace),
      hints: { title: mission.title, objective: mission.objective, code: hasWorkspace },
    });
    if (!res.ok) {
      await this.block(mission, ctx, `Falha ao gerar o plano: ${res.error}`);
      return null;
    }

    let plan;
    try {
      plan = parsePlan(res.text);
    } catch (e) {
      await this.block(mission, ctx, `Plano em formato inválido: ${(e as Error).message}`);
      return null;
    }
    const errors = validatePlan(plan, ctx.agents.map((a) => a.slug));
    if (errors.length) {
      await this.block(mission, ctx, `Plano inválido: ${errors.join(" ")}`);
      return null;
    }

    const created = await this.store.createTasks(
      mission.id,
      plan.tasks.map((t, i) => {
        const assignee = ctx.bySlug.get(t.assignee)!;
        // Quem revisa é a QA; se a tarefa for da própria QA, o orquestrador revisa.
        const reviewer = assignee.id === ctx.reviewer.id ? ctx.orchestrator : ctx.reviewer;
        return {
          key: t.key,
          title: t.title,
          description: t.description,
          acceptanceCriteria: t.acceptanceCriteria,
          order: i,
          priority: t.priority ?? 2,
          assigneeId: assignee.id,
          reviewerId: reviewer.id,
          toolSlug: t.tool ?? null,
          maxAttempts: this.maxAttempts,
          timeoutMs: this.taskTimeoutMs,
          dependsOnKeys: t.dependsOn,
        };
      }),
    );

    await this.store.updateMission(mission.id, { planSummary: plan.summary });
    await this.store.addMessage({
      missionId: mission.id,
      fromAgentId: ctx.planner.id,
      toAgentId: ctx.orchestrator.id,
      kind: "PLAN",
      content: plan.summary,
    });
    await this.store.addMemory({
      scope: "MISSION",
      missionId: mission.id,
      agentId: ctx.planner.id,
      key: "plano",
      content: plan.summary,
      tags: ["plano"],
    });
    await this.store.addEvent({
      missionId: mission.id,
      agentId: ctx.planner.id,
      type: "PLAN_CREATED",
      summary: `Plano criado com ${created.length} tarefas.`,
    });
    for (const t of created) {
      const a = ctx.byId.get(t.assigneeId)!;
      await this.store.addMessage({
        missionId: mission.id,
        taskId: t.id,
        fromAgentId: ctx.orchestrator.id,
        toAgentId: a.id,
        kind: "DELEGATION",
        content: `${a.name}, você é responsável por "${t.title}". Critério de aceite: ${t.acceptanceCriteria}`,
      });
      await this.store.addEvent({
        missionId: mission.id,
        taskId: t.id,
        agentId: a.id,
        type: "TASK_DELEGATED",
        summary: `${t.key} "${t.title}" delegada a ${a.name}.`,
      });
    }
    return { summary: plan.summary, tasks: created };
  }

  private async executeTask(mission: MissionRecord, task: TaskRecord, all: TaskRecord[], ctx: Ctx) {
    const agent = ctx.byId.get(task.assigneeId);
    if (!agent) {
      await this.failTask(mission, task, "Responsável não encontrado.");
      return;
    }

    // 1) Permissões e aprovação da ferramenta
    let tool: ToolInfo | null = null;
    if (task.toolSlug) {
      tool = ctx.tools.get(task.toolSlug) ?? null;
      if (!tool) {
        await this.failTask(mission, task, `Ferramenta desconhecida: ${task.toolSlug}.`);
        return;
      }
      if (!canUseTool(agent, tool.slug)) {
        await this.store.addEvent({
          missionId: mission.id,
          taskId: task.id,
          agentId: agent.id,
          type: "PERMISSION_DENIED",
          summary: `${agent.name} (${agent.role}) não tem permissão para usar "${tool.name}".`,
        });
        await this.failTask(mission, task, `Permissão negada: ${agent.name} não pode usar "${tool.name}".`);
        return;
      }
      const decision = approvalRequiredForTool(agent, tool);
      if (decision.required && !task.actionApproved) {
        await this.store.createApproval({
          missionId: mission.id,
          taskId: task.id,
          requestedById: agent.id,
          kind: "SENSITIVE_ACTION",
          title: `${agent.name} quer usar "${tool.name}" em "${task.title}"`,
          reason: decision.reason,
          payload: { toolSlug: tool.slug, taskKey: task.key, description: task.description },
        });
        await this.store.updateTask(task.id, { status: "AWAITING_APPROVAL" });
        await this.store.setAgentStatus(agent.id, "AWAITING_APPROVAL");
        await this.store.addEvent({
          missionId: mission.id,
          taskId: task.id,
          agentId: agent.id,
          type: "APPROVAL_REQUESTED",
          summary: `${agent.name} pediu aprovação para usar "${tool.name}".`,
        });
        return;
      }
    }

    // 2) Execução
    const attempt = task.attempts + 1;
    // Reivindicação atômica: se outro worker pegou (ou a tarefa saiu de "A fazer"), não executa.
    const claimed = await this.store.claimTask(task.id, RUNNER_ID, attempt);
    if (!claimed) {
      await this.store.addEvent({ missionId: mission.id, taskId: task.id, type: "TASK_CLAIM_SKIPPED", summary: `"${task.title}" já estava com outro worker ou saiu da fila; não foi executada de novo.` });
      return;
    }
    await this.setStage(mission.id, `${agent.name} executando ${task.key} "${task.title}" (tentativa ${attempt}/${task.maxAttempts})`);
    await this.store.setAgentStatus(agent.id, "WORKING");
    await this.store.addEvent({
      missionId: mission.id,
      taskId: task.id,
      agentId: agent.id,
      type: "TASK_STARTED",
      summary: `${agent.name} começou "${task.title}" (tentativa ${attempt}/${task.maxAttempts}).`,
    });

    const deps = all.filter((t) => task.dependsOn.includes(t.id));
    const ws = this.code ? await this.code.getWorkspace(mission.id) : null;
    const wsPrompt = ws && this.code ? { branch: ws.branch, files: await this.code.projectFiles(mission.id) } : null;
    const res = await this.call({
      mission,
      agent,
      taskId: task.id,
      kind: "EXECUTE",
      purpose: "execute",
      attempt,
      timeoutMs: task.timeoutMs,
      prompt: executePrompt(mission, task, deps, tool, wsPrompt),
      hints: {
        agentName: agent.name,
        agentSlug: agent.slug,
        taskKey: task.key,
        taskTitle: task.title,
        taskDescription: task.description,
        acceptanceCriteria: task.acceptanceCriteria,
        toolName: tool?.name,
        attempt,
        reviewNotes: task.reviewNotes,
        code: ws !== null,
        missionTitle: mission.title,
        objective: mission.objective,
      },
    });
    await this.store.setAgentStatus(agent.id, "ONLINE");

    if (!res.ok) {
      await this.retryOrFail(mission, task, attempt, `${res.timeout ? "Timeout" : "Erro"} na execução: ${res.error}`);
      return;
    }

    let output = res.text;
    if (ws && this.code) {
      // Arquivos vão para o workspace (validados); a tarefa guarda só o relatório.
      const applied = await this.code.applyTaskOutput({
        missionId: mission.id,
        taskId: task.id,
        agent: { id: agent.id, name: agent.name, slug: agent.slug },
        output,
        fallbackMessage: `chore(${task.key.toLowerCase()}): ${task.title}`,
      });
      output = applied.report;
    }
    if (tool) {
      const exec = getToolExecutor(tool.slug);
      if (exec) {
        const r = await exec({ agentName: agent.name, taskTitle: task.title, content: output });
        output += `\n\n${r.output}`;
        await this.store.addEvent({
          missionId: mission.id,
          taskId: task.id,
          agentId: agent.id,
          type: "TOOL_EXECUTED",
          summary: `${agent.name} usou "${tool.name}"${r.isMock ? " (simulado)" : ""}.`,
        });
      }
    }

    // Mesma entrega da tentativa anterior = sinal de que a tarefa anda em círculo.
    const repeated = isRepeat(task.output, output);
    await this.store.updateTask(task.id, { status: "IN_REVIEW", output, ...(repeated ? { stallCount: (task.stallCount ?? 0) + 1 } : {}) });
    if (repeated) {
      await this.store.addEvent({ missionId: mission.id, taskId: task.id, agentId: agent.id, type: "TASK_REPEATED", summary: `${agent.name} entregou "${task.title}" igual à tentativa anterior.` });
    }
    await this.store.addMessage({
      missionId: mission.id,
      taskId: task.id,
      fromAgentId: agent.id,
      toAgentId: task.reviewerId,
      kind: "RESULT",
      content: output,
    });

    // 3) Revisão
    await this.review(mission, { ...task, attempts: attempt, output }, agent, ctx);
  }

  private async review(mission: MissionRecord, task: TaskRecord, author: AgentProfile, ctx: Ctx) {
    const reviewer = (task.reviewerId && ctx.byId.get(task.reviewerId)) || ctx.reviewer;
    await this.setStage(mission.id, `${reviewer.name} revisando ${task.key} "${task.title}"`);
    await this.store.setAgentStatus(reviewer.id, "WORKING");
    const res = await this.call({
      mission,
      agent: reviewer,
      taskId: task.id,
      kind: "REVIEW",
      purpose: "review",
      attempt: task.attempts,
      prompt: reviewPrompt(task, task.output ?? ""),
      hints: { taskKey: task.key, attempt: task.attempts },
    });
    await this.store.setAgentStatus(reviewer.id, "ONLINE");

    let verdict: { approved: boolean; notes: string };
    if (!res.ok) verdict = { approved: false, notes: `Revisão não concluída: ${res.error}` };
    else {
      try {
        verdict = parseReview(res.text);
      } catch {
        verdict = { approved: false, notes: "Revisão retornou formato inválido." };
      }
    }

    await this.store.addMessage({
      missionId: mission.id,
      taskId: task.id,
      fromAgentId: reviewer.id,
      toAgentId: author.id,
      kind: "REVIEW",
      content: `${verdict.approved ? "Aprovado" : "Devolvido para correção"}: ${verdict.notes}`,
    });

    if (verdict.approved) {
      await this.store.updateTask(task.id, { status: "DONE", reviewNotes: verdict.notes });
      await this.store.addEvent({
        missionId: mission.id,
        taskId: task.id,
        agentId: reviewer.id,
        type: "TASK_APPROVED",
        summary: `${reviewer.name} aprovou "${task.title}".`,
      });
    } else {
      // Mesma devolução da revisão anterior = sinal de que a tarefa anda em círculo.
      const fresh = await this.store.getTask(task.id);
      const sameNotes = isRepeat(task.reviewNotes, verdict.notes);
      await this.store.updateTask(task.id, { reviewNotes: verdict.notes, ...(sameNotes ? { stallCount: (fresh?.stallCount ?? 0) + 1 } : {}) });
      await this.store.addEvent({
        missionId: mission.id,
        taskId: task.id,
        agentId: reviewer.id,
        type: "TASK_RETURNED",
        summary: `${reviewer.name} devolveu "${task.title}": ${verdict.notes}`,
      });
      await this.retryOrFail(mission, task, task.attempts, `Reprovada na revisão: ${verdict.notes}`);
    }
  }

  /**
   * Fechamento de missão com workspace: Vera roda lint/testes/build e revisa o
   * diff. Se pedir ajustes (ou testes falharem), cria tarefa de correção para o
   * engenheiro e devolve null (o loop continua). Se aprovar, Atlas consolida,
   * prepara artefatos e PR e a missão espera a aprovação MERGE do usuário.
   */
  private async finishCode(mission: MissionRecord, tasks: TaskRecord[], ctx: Ctx, ws: WorkspaceInfo): Promise<MissionRecord | null> {
    const code = this.code!;
    const reviewer = ctx.reviewer;
    const round = ws.reviewRounds + 1;
    await code.setStatus(mission.id, "IN_REVIEW", { reviewRounds: round });
    await this.setStage(mission.id, `${reviewer.name} revisando o código (rodada ${round}): lint, testes, build e diff`);
    await this.store.setAgentStatus(reviewer.id, "WORKING");
    await this.store.addEvent({
      missionId: mission.id,
      agentId: reviewer.id,
      type: "CODE_REVIEW_STARTED",
      summary: `${reviewer.name} começou a revisão de código (rodada ${round}): lint, testes, build e diff.`,
    });

    const checks = await code.runChecks({ missionId: mission.id, round, agentId: reviewer.id, simulate: this.provider.isMock });
    const material = await code.reviewMaterial(mission.id);
    const res = await this.call({
      mission,
      agent: reviewer,
      kind: "REVIEW",
      purpose: "code_review",
      attempt: round,
      prompt: codeReviewPrompt(mission, material, checks.runs),
      hints: { round, testsFailed: checks.failed, files: material.files },
    });
    await this.store.setAgentStatus(reviewer.id, "ONLINE");

    let verdict;
    try {
      verdict = res.ok ? parseCodeReview(res.text) : null;
    } catch {
      verdict = null;
    }
    verdict ??= {
      approved: false,
      summary: res.ok ? "Revisão retornou formato inválido." : `Revisão não concluída: ${res.error}`,
      approvedPoints: [],
      risks: [],
      requestedChanges: ["Refazer a revisão de código."],
    };
    // Testes falhando nunca passam pela revisora.
    if (checks.failed && verdict.approved) {
      verdict = { ...verdict, approved: false, requestedChanges: [...verdict.requestedChanges, "Corrigir os testes que falharam."] };
    }
    await code.recordReview({ missionId: mission.id, round, reviewerId: reviewer.id, ...verdict });
    const failedCmds = checks.runs.filter((r) => r.status === "FAILED" || r.status === "TIMEOUT");
    await this.store.addMessage({
      missionId: mission.id,
      fromAgentId: reviewer.id,
      toAgentId: ctx.orchestrator.id,
      kind: "REVIEW",
      content: [
        `${verdict.approved ? "Código aprovado" : "Ajustes pedidos"} (rodada ${round}): ${verdict.summary}`,
        checks.runs.length ? `Testes: ${checks.runs.map((r) => `${r.command} ${r.status.toLowerCase()}`).join(" · ")}` : "",
        verdict.requestedChanges.length ? `Pedidos: ${verdict.requestedChanges.join("; ")}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
    });
    await this.store.addEvent({
      missionId: mission.id,
      agentId: reviewer.id,
      type: verdict.approved ? "CODE_REVIEW_APPROVED" : "CODE_REVIEW_CHANGES",
      summary: verdict.approved
        ? `${reviewer.name} aprovou o código (rodada ${round}).`
        : `${reviewer.name} pediu ajustes no código (rodada ${round})${failedCmds.length ? `: ${failedCmds.map((c) => c.command).join(", ")} falhou` : ""}.`,
    });

    if (!verdict.approved && round < MAX_REVIEW_ROUNDS) {
      // Pingue-pongue: a Vera pede exatamente os mesmos ajustes da rodada anterior.
      const requested = [...verdict.requestedChanges, ...failedCmds.map((c) => `Comando falhando: ${c.command}`)].join("\n");
      const sig = signature(requested);
      const prevSig = (await this.store.getMission(mission.id))?.lastReviewSig ?? null;
      if (prevSig && prevSig === sig) {
        await code.setStatus(mission.id, "IN_PROGRESS");
        return this.raiseNoProgress(
          mission.id,
          ctx,
          `${reviewer.name} pediu os mesmos ajustes na rodada ${round} e na anterior: a correção não está resolvendo (${verdict.requestedChanges.slice(0, 3).join("; ") || "testes falhando"}).`,
          [],
          "code_review",
          { requested },
        );
      }
      await this.store.updateMission(mission.id, { lastReviewSig: sig });
      await this.createFixTask(
        mission.id,
        ctx,
        [
          `Ajustes pedidos por ${reviewer.name} na revisão de código (rodada ${round}):`,
          ...verdict.requestedChanges.map((c) => `- ${c}`),
          ...failedCmds.map((c) => `- Comando falhando: ${c.command} — ${c.summary}`),
        ].join("\n"),
        `Revisão de código, rodada ${round}`,
      );
      await code.setStatus(mission.id, "IN_PROGRESS");
      return null;
    }

    // Portão de segurança (Rex ataca, Bia faz a triagem). Crítico/alto aberto
    // devolve para correção; depois de MAX_SECURITY_ROUNDS a entrega fica bloqueada.
    let gate: GateVerdict | null = null;
    if (this.security) {
      const g = await this.securityGate(mission, ctx);
      if (g === "fixing") {
        await code.setStatus(mission.id, "IN_PROGRESS");
        return null;
      }
      gate = g;
    }
    const securityBlocked = !!gate && gate.blocking.length > 0;

    // Aprovado (ou rodadas esgotadas: o usuário decide, com os riscos à vista).
    const text = await this.consolidateText(mission, tasks, ctx);
    if (text === null) return this.block(mission, ctx, "Falha na consolidação final da entrega.");
    const agentNames = [...new Set(tasks.map((t) => ctx.byId.get(t.assigneeId)?.name).filter((n): n is string => !!n)), reviewer.name, ctx.orchestrator.name];
    if (gate) for (const slug of ["rex", "bia"]) { const a = ctx.bySlug.get(slug); if (a && !agentNames.includes(a.name)) agentNames.push(a.name); }
    const prep = await code.prepareDelivery({
      missionId: mission.id,
      title: mission.title,
      summary: text,
      agentNames,
      security: gate ? { summary: gate.summary, blocked: securityBlocked } : undefined,
    });
    await this.store.createApproval({
      missionId: mission.id,
      requestedById: ctx.orchestrator.id,
      kind: "MERGE",
      title: `Entrega de código: "${mission.title}"`,
      reason: prep.blocked
        ? prep.blocked
        : [
            verdict.approved ? `${reviewer.name} aprovou o código.` : `${reviewer.name} ainda pede ajustes após ${round} rodadas: decida com os riscos à vista.`,
            prep.testsPassing ? "Testes e build passaram." : "Os testes NÃO passaram (ou não rodaram): mesclar exige aceite explícito do risco.",
            gate
              ? securityBlocked
                ? `BLOQUEADA pelo portão de segurança: ${gate.blocking.length} achado(s) crítico/alto aberto(s). Corrija e passe no reteste, ou registre o aceite de risco com justificativa e validade.`
                : `Portão de segurança aprovado. ${gate.summary}`
              : "",
            prep.prAvailable ? "O PR pode ser aberto no GitHub." : prep.prUnavailableReason,
          ]
            .filter(Boolean)
            .join(" "),
      payload: {
        testsPassing: prep.testsPassing,
        reviewApproved: verdict.approved,
        blocked: prep.blocked,
        round,
        prAvailable: prep.prAvailable,
        securityBlocked,
        securityScanId: gate?.scanId ?? null,
        securityScheduled: gate?.scheduled.length ?? 0,
      },
    });
    await this.store.addEvent({
      missionId: mission.id,
      agentId: ctx.orchestrator.id,
      type: "DELIVERY_READY",
      summary: `${ctx.orchestrator.name} preparou a entrega de código e pediu sua aprovação para mesclar.`,
    });
    return this.store.updateMission(mission.id, { status: "AWAITING_APPROVAL", result: text });
  }

  /**
   * Portão de segurança de uma rodada: ferramentas automáticas → Rex ataca (e
   * repete as explorações pendentes de reteste) → Bia faz a triagem →
   * veredito. Com crítico/alto aberto e rodadas sobrando, cria as tarefas de
   * correção (Kai para código, Otto para infra) e devolve "fixing".
   */
  private async securityGate(mission: MissionRecord, ctx: Ctx): Promise<GateVerdict | "fixing" | null> {
    const sec = this.security!;
    const rex = ctx.bySlug.get("rex") ?? null;
    const bia = ctx.bySlug.get("bia") ?? null;
    const team = [rex, bia].filter((a): a is AgentProfile => !!a);
    for (const a of team) await this.store.setAgentStatus(a.id, "WORKING");
    let openScanId: string | null = null;
    try {
      const start = await sec.startGate({ missionId: mission.id, simulate: this.provider.isMock, rexId: rex?.id ?? null });
      if (!start) return null;
      openScanId = start.scanId;
      await this.store.addEvent({
        missionId: mission.id,
        agentId: rex?.id ?? null,
        type: "SECURITY_GATE_STARTED",
        summary: `Portão de segurança (rodada ${start.round}): varreduras automáticas${rex ? ` e ataque do ${rex.name}` : ""}${start.retest.length ? `, com reteste de ${start.retest.length} achado(s)` : ""}.`,
      });

      // Rex: tenta explorar o que mudou, sem corrigir nada.
      let red: RedTeamResult | null = null;
      let redNote: string | undefined;
      if (rex) {
        const res = await this.call({
          mission,
          agent: rex,
          kind: "REVIEW",
          purpose: "red_team",
          attempt: start.round,
          prompt: redTeamPrompt({
            missionTitle: mission.title,
            objective: mission.objective,
            patch: start.patch,
            files: start.files,
            toolReport: start.toolReport,
            retest: start.retest,
            target: start.target,
          }),
          hints: { patch: start.patch, retest: start.retest, deep: false, files: start.files },
        });
        try {
          red = res.ok ? parseRedTeam(res.text) : null;
        } catch {
          red = null;
        }
        if (!red) redNote = res.ok ? "Rex devolveu formato inválido." : `Rex não concluiu: ${res.error}`;
      } else redNote = "Agente Rex não cadastrado: só as ferramentas automáticas rodaram.";
      await sec.recordRedTeam({ scanId: start.scanId, result: red, note: redNote, rexId: rex?.id ?? null });

      // Bia: confirma ou descarta (com justificativa), define severidade, dono e prazo.
      const items = await sec.untriaged(start.scanId);
      let triage: TriageResult | null = null;
      let triageNote: string | undefined;
      if (items.length && bia) {
        const res = await this.call({
          mission,
          agent: bia,
          kind: "REVIEW",
          purpose: "triage",
          attempt: start.round,
          prompt: triagePrompt({ scope: `missão "${mission.title}"`, items }),
          hints: { items },
        });
        try {
          triage = res.ok ? parseTriage(res.text) : null;
        } catch {
          triage = null;
        }
        if (!triage) triageNote = res.ok ? "Bia devolveu formato inválido: achados ficam como abertos." : `Triagem não concluída: ${res.error}`;
      } else if (items.length) triageNote = "Agente Bia não cadastrada: achados ficam como abertos, com a severidade das ferramentas.";
      if (items.length) {
        await sec.applyTriage({
          scanId: start.scanId,
          result: triage,
          note: triageNote,
          biaId: bia?.id ?? null,
          owners: { kai: ctx.bySlug.get("kai")?.id ?? null, otto: ctx.bySlug.get("otto")?.id ?? null },
        });
      }

      const verdict = await sec.finishGate(start.scanId);
      openScanId = null;
      const reporter = bia ?? rex ?? ctx.orchestrator;
      await this.store.addMessage({
        missionId: mission.id,
        fromAgentId: reporter.id,
        toAgentId: ctx.orchestrator.id,
        kind: "REVIEW",
        content: `Portão de segurança (rodada ${start.round}): ${verdict.summary}`,
      });
      await this.store.addEvent({
        missionId: mission.id,
        agentId: reporter.id,
        type: verdict.blocking.length ? "SECURITY_GATE_BLOCKED" : verdict.aiPending ? "SECURITY_GATE_AI_PENDING" : "SECURITY_GATE_PASSED",
        summary: verdict.blocking.length
          ? `Portão de segurança: ${verdict.blocking.length} achado(s) crítico/alto aberto(s) (${verdict.blocking.map((b) => `${SEVERITY_LABEL[b.severity]}: ${b.title}`).slice(0, 3).join("; ")})${verdict.aiPending ? "; análise de IA pendente" : ""}.`
          : verdict.aiPending
            ? `Portão de segurança concluído com ressalvas (rodada ${start.round}): análise de IA pendente. Não é aprovação; o merge espera a reanálise ou a sua decisão.`
            : `Portão de segurança aprovado (rodada ${start.round}).`,
      });

      if (!verdict.blocking.length || !start.autoFix) return verdict;

      // Devolve para correção: uma tarefa por responsável, com a recomendação da Bia.
      const groups = new Map<string, GateItem[]>();
      for (const item of verdict.blocking) {
        const ownerId = item.assigneeId ?? ctx.bySlug.get(ownerFor(item.category))?.id ?? ctx.bySlug.get("kai")?.id ?? ctx.orchestrator.id;
        groups.set(ownerId, [...(groups.get(ownerId) ?? []), item]);
      }
      for (const [ownerId, list] of groups) {
        const owner = ctx.byId.get(ownerId) ?? null;
        const task = await this.createFixTask(
          mission.id,
          ctx,
          [
            `[segurança] Correções pedidas pela ${bia?.name ?? "Blue Team"} após o ataque do ${rex?.name ?? "Red Team"} (rodada ${start.round}):`,
            ...list.map((i) => `- [segurança] ${SEVERITY_LABEL[i.severity]} · ${i.title} (${i.location})${i.cwe ? ` · ${i.cwe}` : ""}`),
            "Corrija na causa, adicione teste de regressão e não altere o escopo da missão. O Rex vai repetir a mesma exploração no reteste.",
          ].join("\n"),
          `segurança, rodada ${start.round}`,
          owner,
        );
        await sec.markInFix(
          list.map((i) => i.id),
          task.id,
        );
      }
      return "fixing";
    } catch (e) {
      // Pausa no meio do portão (cota/teto): fecha a varredura aberta; a próxima rodada refaz.
      if (openScanId) await sec.finishGate(openScanId, { aiInterrupted: `a missão pausou no meio do portão: ${(e as Error).message}`.slice(0, 300) }).catch(() => undefined);
      throw e;
    } finally {
      for (const a of team) await this.store.setAgentStatus(a.id, "ONLINE");
    }
  }

  /** Tarefa de correção (pedida pela revisora, pela Bia ou pelo usuário). Padrão: o engenheiro. */
  private async createFixTask(missionId: string, ctx: Ctx, description: string, origin: string, assignee: AgentProfile | null = null): Promise<TaskRecord> {
    const engineer = assignee ?? ctx.agents.find((a) => a.slug === "kai") ?? ctx.agents.find((a) => a.tools.includes("code_sandbox")) ?? ctx.orchestrator;
    const existing = await this.store.listTasks(missionId);
    const n = existing.filter((t) => /^F\d+$/.test(t.key)).length + 1;
    const [task] = await this.store.createTasks(missionId, [
      {
        key: `F${n}`,
        title: `Ajustes: ${origin}`,
        description,
        acceptanceCriteria: "Todos os pontos pedidos foram resolvidos e os testes passam.",
        order: existing.length,
        priority: 1,
        assigneeId: engineer.id,
        reviewerId: ctx.reviewer.id === engineer.id ? ctx.orchestrator.id : ctx.reviewer.id,
        toolSlug: engineer.tools.includes("code_sandbox") ? "code_sandbox" : null,
        maxAttempts: this.maxAttempts,
        timeoutMs: this.taskTimeoutMs,
        dependsOnKeys: [],
      },
    ]);
    const created = (await this.store.listTasks(missionId)).find((t) => t.key === `F${n}`) ?? task;
    // A observação vira a nota de revisão: o agente vê o pedido no prompt.
    await this.store.updateTask(created.id, { reviewNotes: description });
    await this.store.addMessage({
      missionId,
      taskId: created.id,
      fromAgentId: ctx.orchestrator.id,
      toAgentId: engineer.id,
      kind: "DELEGATION",
      content: `${engineer.name}, ajustes para a entrega (${origin}):\n${description}`,
    });
    await this.store.addEvent({
      missionId,
      taskId: created.id,
      agentId: engineer.id,
      type: "TASK_DELEGATED",
      summary: `F${n} "Ajustes: ${origin}" delegada a ${engineer.name}.`,
    });
    return created;
  }

  private async consolidateText(mission: MissionRecord, tasks: TaskRecord[], ctx: Ctx): Promise<string | null> {
    const res = await this.call({
      mission,
      agent: ctx.orchestrator,
      kind: "CONSOLIDATE",
      purpose: "consolidate",
      attempt: 1,
      prompt: consolidatePrompt(mission, tasks),
      hints: {
        title: mission.title,
        objective: mission.objective,
        results: tasks.map((t) => ({ title: t.title, agent: ctx.byId.get(t.assigneeId)?.name ?? "?", status: t.status })),
        code: true,
      },
    });
    if (!res.ok) return null;
    await this.store.addMessage({ missionId: mission.id, fromAgentId: ctx.orchestrator.id, kind: "FINAL", content: res.text });
    return res.text;
  }

  private async consolidate(mission: MissionRecord, tasks: TaskRecord[], ctx: Ctx): Promise<MissionRecord> {
    const res = await this.call({
      mission,
      agent: ctx.orchestrator,
      kind: "CONSOLIDATE",
      purpose: "consolidate",
      attempt: 1,
      prompt: consolidatePrompt(mission, tasks),
      hints: {
        title: mission.title,
        objective: mission.objective,
        results: tasks.map((t) => ({ title: t.title, agent: ctx.byId.get(t.assigneeId)?.name ?? "?", status: t.status })),
      },
    });
    if (!res.ok) return this.block(mission, ctx, `Falha na consolidação final: ${res.error}`);

    await this.store.addMessage({
      missionId: mission.id,
      fromAgentId: ctx.orchestrator.id,
      kind: "FINAL",
      content: res.text,
    });
    await this.store.addMemory({
      scope: "MISSION",
      missionId: mission.id,
      agentId: ctx.orchestrator.id,
      key: "resultado-final",
      content: res.text,
      tags: ["resultado"],
    });
    await this.store.addEvent({
      missionId: mission.id,
      agentId: ctx.orchestrator.id,
      type: "MISSION_COMPLETED",
      summary: `${ctx.orchestrator.name} entregou o resultado final.`,
    });
    return this.store.updateMission(mission.id, { status: "COMPLETED", result: res.text, completedAt: new Date() });
  }

  // ------------------------------------------------------------------
  // Auxiliares
  // ------------------------------------------------------------------

  private async call(p: {
    mission: MissionRecord;
    agent: AgentProfile;
    taskId?: string;
    kind: RunKind;
    purpose: LLMPurpose;
    attempt: number;
    prompt: string;
    hints: Record<string, unknown>;
    timeoutMs?: number;
  }): Promise<CallResult> {
    // Tetos antes de cada chamada (missão inteira e por agente): pausa sem gastar tentativa.
    const fresh = (await this.store.getMission(p.mission.id)) ?? p.mission;
    const ceiling = checkUsageCeilings(fresh);
    if (ceiling) throw new MissionPauseError({ kind: "guard", violation: ceiling });
    if ((await this.store.countAgentRuns(fresh.id, p.agent.id)) >= fresh.maxCallsPerAgent) {
      throw new MissionPauseError({
        kind: "guard",
        violation: { kind: "USAGE", limit: "agentCalls", agentName: p.agent.name, message: `${p.agent.name} atingiu o teto de ${fresh.maxCallsPerAgent} chamadas nesta missão.` },
      });
    }

    const startedAt = new Date();
    // No mock o modelo do agente é simbólico; no free/paid quem escolhe é o roteamento.
    const model = this.provider.isMock ? (!p.agent.model || p.agent.model.startsWith("mock") ? this.provider.defaultModel : p.agent.model) : undefined;
    const base = {
      missionId: p.mission.id,
      taskId: p.taskId ?? null,
      agentId: p.agent.id,
      kind: p.kind,
      attempt: p.attempt,
      provider: this.provider.id,
      model: model ?? "roteado",
      isMock: this.provider.isMock,
      startedAt,
    };
    const metrics = (meta: CallMeta | null | undefined) => ({
      retries: meta?.retries ?? 0,
      fallbacks: meta?.fallbacks ?? 0,
      quotaWaitMs: meta?.quotaWaitMs ?? 0,
      contextTrimmed: meta?.contextTrimmed ?? 0,
      cached: meta?.cached ?? false,
      errorKind: meta?.errorKind ?? null,
    });
    try {
      const res = await withTimeout(p.timeoutMs ?? this.taskTimeoutMs, (signal) =>
        this.provider.complete({
          purpose: p.purpose,
          model,
          system: agentSystemPrompt(p.agent),
          prompt: p.prompt,
          hints: p.hints,
          signal,
          agentSlug: p.agent.slug,
          missionId: p.mission.id,
          taskId: p.taskId ?? null,
          sensitive: fresh.sensitive,
          allowDataUse: fresh.allowDataUse,
          validate: VALIDATORS[p.purpose],
        }),
      );
      const finishedAt = new Date();
      const durationMs = finishedAt.getTime() - startedAt.getTime();
      await this.store.addRun({
        ...base,
        provider: res.meta?.provider && !this.provider.isMock ? res.meta.provider : base.provider,
        model: res.model,
        status: "SUCCESS",
        inputTokens: res.inputTokens,
        outputTokens: res.outputTokens,
        costUsd: res.costUsd,
        durationMs,
        output: res.text.slice(0, 20_000),
        finishedAt,
        ...metrics(res.meta),
      });
      await this.store.addMissionUsage(p.mission.id, {
        inputTokens: res.inputTokens,
        outputTokens: res.outputTokens,
        costUsd: res.costUsd,
        calls: res.meta?.cached ? 0 : Math.max(1, res.meta?.attempts ?? 1),
        modelMs: durationMs,
      });
      return { ok: true, text: res.text };
    } catch (err) {
      const timeout = err instanceof TimeoutError;
      const error = err instanceof Error ? err.message : String(err);
      const finishedAt = new Date();
      const durationMs = finishedAt.getTime() - startedAt.getTime();
      const meta = err instanceof QuotaExhaustedError || err instanceof ProviderDecisionError ? err.meta : null;
      await this.store.addRun({
        ...base,
        status: timeout ? "TIMEOUT" : "FAILED",
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        durationMs,
        error,
        finishedAt,
        ...metrics(meta),
        errorKind: err instanceof QuotaExhaustedError ? "quota" : err instanceof ProviderDecisionError ? err.reason : meta?.errorKind ?? (timeout ? "timeout" : null),
      });
      await this.store.addMissionUsage(p.mission.id, { inputTokens: 0, outputTokens: 0, costUsd: 0, calls: meta?.attempts ?? (this.provider.isMock ? 0 : 1), modelMs: durationMs });
      if (err instanceof QuotaExhaustedError) {
        throw new MissionPauseError({ kind: "quota", retryAt: err.retryAt, detail: err.message });
      }
      if (err instanceof ProviderDecisionError) {
        throw new MissionPauseError({ kind: "decision", reason: err.reason, provider: err.provider, detail: err.message });
      }
      await this.store.addEvent({
        missionId: p.mission.id,
        taskId: p.taskId ?? null,
        agentId: p.agent.id,
        type: timeout ? "RUN_TIMEOUT" : "RUN_FAILED",
        summary: `${p.agent.name}: ${error}`,
      });
      return { ok: false, error, timeout };
    }
  }

  private async retryOrFail(mission: MissionRecord, task: TaskRecord, attempt: number, reason: string) {
    if (attempt >= task.maxAttempts) {
      await this.failTask(mission, task, `${reason} (tentativas esgotadas: ${attempt}/${task.maxAttempts})`);
    } else {
      await this.store.updateTask(task.id, { status: "TODO" });
    }
  }

  private async failTask(mission: MissionRecord, task: TaskRecord, reason: string) {
    await this.store.updateTask(task.id, { status: "FAILED", reviewNotes: reason });
    await this.store.addEvent({
      missionId: mission.id,
      taskId: task.id,
      agentId: task.assigneeId,
      type: "TASK_FAILED",
      summary: `"${task.title}" falhou: ${reason}`,
    });
  }

  private async raiseGuard(missionIn: MissionRecord, v: GuardViolation, ctx: Ctx): Promise<MissionRecord> {
    const mission = (await this.store.getMission(missionIn.id)) ?? missionIn;
    const usage = {
      calls: mission.calls,
      inputTokens: mission.inputTokens,
      outputTokens: mission.outputTokens,
      modelMinutes: round(mission.modelMs / 60_000, 1),
      costUsd: round(mission.totalCostUsd, 4),
    };
    const titles: Record<string, string> = {
      ITERATION_LIMIT: "Limite de iterações atingido",
      BUDGET: "Limite de custo/tokens da missão atingido",
      calls: "Teto de chamadas atingido",
      agentCalls: `Teto de chamadas por agente atingido${v.kind === "USAGE" && v.agentName ? ` (${v.agentName})` : ""}`,
      inputTokens: "Teto de tokens de entrada atingido",
      outputTokens: "Teto de tokens de saída atingido",
      minutes: "Tempo máximo de modelo atingido",
    };
    const title = v.kind === "USAGE" ? titles[v.limit] : titles[v.kind];
    const options = limitOptions(v.kind, mission, v.kind === "USAGE" ? { limit: v.limit, agentName: v.agentName } : {});
    const consumption = `Consumo até aqui: ${usage.calls} chamada(s), ${usage.inputTokens} tokens de entrada, ${usage.outputTokens} de saída, ${usage.modelMinutes} min de modelo, US$ ${usage.costUsd.toFixed(4)}.`;
    // Tarefas em andamento voltam para a fila (sem perder tentativa).
    await this.requeueInFlight(mission.id, ctx);
    const partial = await this.partialWork(mission.id);
    await this.store.createApproval({
      missionId: mission.id,
      requestedById: ctx.orchestrator.id,
      kind: v.kind === "USAGE" ? "BUDGET" : v.kind,
      title,
      reason: [
        v.message,
        consumption,
        v.kind === "ITERATION_LIMIT" ? ITERATION_MEANING : "",
        `Feito até aqui: ${partial.text}.`,
        `Escolha quanto liberar (${options.map((o) => o.label).join(" ou ")}) ou encerre a missão mantendo o trabalho parcial.`,
      ]
        .filter(Boolean)
        .join(" "),
      payload: { limit: v.kind === "USAGE" ? v.limit : v.kind, usage, options, partial: partial.data },
    });
    await this.store.addEvent({ missionId: mission.id, type: "GUARD_TRIGGERED", summary: v.message, data: { usage, options: options.map((o) => o.label) } });
    return this.store.updateMission(mission.id, { status: "AWAITING_APPROVAL", stage: null, lastError: v.message });
  }

  /** O que já foi feito (tarefas concluídas, arquivos e commits), para as decisões de limite. */
  private async partialWork(missionId: string) {
    const tasks = await this.store.listTasks(missionId);
    const done = tasks.filter((t) => t.status === "DONE").length;
    const code = this.code?.partialSummary ? await this.code.partialSummary(missionId).catch(() => null) : null;
    const data = { doneTasks: done, totalTasks: tasks.length, changes: code?.changes ?? null, commits: code?.commits ?? null };
    const text = [`${done} de ${tasks.length} tarefa(s) concluída(s)`, code ? `${code.changes} arquivo(s) e ${code.commits} commit(s) na entrega` : ""].filter(Boolean).join(", ");
    return { data, text };
  }

  /**
   * Missão andando em círculo (mesma saída, mesma devolução, mesmos ajustes
   * pedidos, nenhuma tarefa concluída em várias ondas): pausa ANTES do teto,
   * com o que já foi feito e opções fechadas.
   */
  private async raiseNoProgress(missionId: string, ctx: Ctx, why: string, stuck: TaskRecord[], source: "tasks" | "code_review" | "blocked" = "tasks", extra: Record<string, unknown> = {}): Promise<MissionRecord> {
    const mission = (await this.store.getMission(missionId))!;
    await this.requeueInFlight(missionId, ctx);
    const options = limitOptions("NO_PROGRESS", mission);
    const partial = await this.partialWork(missionId);
    await this.store.createApproval({
      missionId,
      requestedById: ctx.orchestrator.id,
      kind: "NO_PROGRESS",
      title: `Missão "${mission.title}" parou de avançar`,
      reason: [
        `${why}`,
        `Pausei antes de gastar mais (${mission.iterations}/${mission.maxIterations} iterações, ${mission.calls}/${mission.maxCalls} chamadas).`,
        `Feito até aqui: ${partial.text}.`,
        "Escreva uma orientação para a equipe (ela vai junto com a próxima tentativa) e escolha quanto liberar, ou encerre mantendo o trabalho parcial.",
      ].join(" "),
      payload: { source, why, stuckTasks: stuck.map((t) => t.id), stuckKeys: stuck.map((t) => t.key), options, partial: partial.data, ...extra },
    });
    await this.store.addEvent({ missionId, type: "NO_PROGRESS", summary: why, data: { source, tasks: stuck.map((t) => t.key) } });
    return this.store.updateMission(missionId, { status: "AWAITING_APPROVAL", stage: null, lastError: why.slice(0, 1000) });
  }

  /** Tarefas que estavam no meio (execução ou revisão) voltam para a fila sem gastar tentativa. */
  private async requeueInFlight(missionId: string, ctx: Ctx) {
    for (const t of await this.store.listTasks(missionId)) {
      if (t.status === "IN_PROGRESS" || t.status === "IN_REVIEW") {
        await this.store.updateTask(t.id, { status: "TODO", attempts: Math.max(0, t.attempts - 1) });
      }
    }
    for (const a of ctx.agents) if (a.status === "WORKING") await this.store.setAgentStatus(a.id, "ONLINE");
    for (const a of await this.store.listAgents()) if (a.status === "WORKING") await this.store.setAgentStatus(a.id, "ONLINE");
  }

  /**
   * Pausa limpa: cota gratuita esgotada (retoma sozinha na previsão), decisão
   * sobre provedor (sensível/chave/sem provedor) ou teto de uso.
   */
  private async pauseMission(missionId: string, e: MissionPauseError): Promise<MissionRecord> {
    const ctx = await this.loadContext();
    const mission = (await this.store.getMission(missionId))!;
    if (e.pause.kind === "guard") return this.raiseGuard(mission, e.pause.violation, ctx);
    await this.requeueInFlight(missionId, ctx);

    if (e.pause.kind === "quota" && e.pause.retryAt) {
      const at = e.pause.retryAt;
      const hhmm = at.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: process.env.APP_TIMEZONE || "America/Sao_Paulo" });
      await this.store.addEvent({
        missionId,
        type: "QUOTA_WAIT",
        summary: `Aguardando cota gratuita: ${e.pause.detail} Retomada automática prevista para ${hhmm}.`,
        data: { resumeAt: at.toISOString() },
      });
      return this.store.updateMission(missionId, { status: "PAUSED", waitReason: `Aguardando cota gratuita. ${e.pause.detail}`.slice(0, 500), resumeAt: at });
    }

    const p = e.pause;
    const reason = p.kind === "quota" ? "quota" : p.reason;
    const titles: Record<string, string> = {
      quota: "Cota gratuita esgotada, sem previsão de retorno",
      sensitive: "Missão sensível: provedor gratuito usaria o conteúdo",
      auth: "Provedor de IA recusou a chave",
      config: "Nenhum provedor de IA disponível",
      paid: "Modelo pago bloqueado",
    };
    const actions: Record<string, string> = {
      quota: "Aprovar tenta de novo agora; recusar encerra a missão.",
      sensitive: "Aprovar libera esse provedor só para esta missão (o conteúdo pode ser usado pelo provedor); recusar encerra a missão. Alternativa: configure outro provedor gratuito para este agente em Provedores de IA e aprove.",
      auth: "Corrija a chave ou o modelo em Provedores de IA e aprove para tentar de novo; recusar encerra a missão.",
      config: "Configure uma chave em Provedores de IA e aprove para tentar de novo; recusar encerra a missão.",
      paid: "Ajuste o perfil em Provedores de IA e aprove para tentar de novo; recusar encerra a missão.",
    };
    await this.store.createApproval({
      missionId,
      requestedById: ctx.orchestrator.id,
      kind: "PROVIDER",
      title: titles[reason] ?? "Decisão sobre o provedor de IA",
      reason: `${p.detail} ${actions[reason] ?? ""}`.trim(),
      payload: { reason, provider: p.kind === "decision" ? p.provider : null },
    });
    await this.store.addEvent({ missionId, type: "PROVIDER_DECISION", summary: `${titles[reason] ?? "Decisão sobre o provedor"}: ${p.detail}` });
    return this.store.updateMission(missionId, { status: "AWAITING_APPROVAL", waitReason: titles[reason] ?? null, resumeAt: null });
  }

  /** Etapa atual (tela) + sinal de vida. */
  private async setStage(missionId: string, stage: string | null) {
    await this.store.updateMission(missionId, { stage: stage ? stage.slice(0, 300) : null }).catch(() => undefined);
  }

  /** Encerra a missão: status final, motivo visível e tarefas abertas fechadas (nada fica "A fazer" para sempre). */
  private async endMission(missionId: string, status: "FAILED" | "CANCELLED", reason: string, event = true): Promise<MissionRecord> {
    const m = await this.store.updateMission(missionId, { status, completedAt: new Date(), lastError: reason.slice(0, 1000), stage: null, runnerId: null, queuedAt: null });
    const closed = await this.store.closeOpenTasks(missionId, reason);
    if (event) await this.store.addEvent({ missionId, type: status === "FAILED" ? "MISSION_FAILED" : "MISSION_CANCELLED", summary: reason, data: { closedTasks: closed } });
    return m;
  }

  private async block(missionIn: MissionRecord, ctx: Ctx, reason: string): Promise<MissionRecord> {
    const mission = (await this.store.getMission(missionIn.id)) ?? missionIn;
    const failed = (await this.store.listTasks(mission.id)).filter((t) => t.status === "FAILED");
    // Mesmo travamento de novo depois de você liberar mais tentativas = sem progresso.
    const before = (await this.store.listApprovals({ missionId: mission.id })).filter((a) => a.kind === "BLOCKED" && a.status === "APPROVED");
    if (before.some((a) => isRepeat(String(a.payload?.why ?? ""), reason))) {
      return this.raiseNoProgress(mission.id, ctx, `A missão travou de novo pelo mesmo motivo depois de você liberar mais tentativas: ${reason}`, failed, "blocked");
    }
    const options = limitOptions("BLOCKED", mission, { stuckTasks: failed.length });
    const partial = await this.partialWork(mission.id);
    await this.store.createApproval({
      missionId: mission.id,
      requestedById: ctx.orchestrator.id,
      kind: "BLOCKED",
      title: `Missão "${mission.title}" travou`,
      reason: `${reason} Feito até aqui: ${partial.text}. ${failed.length ? `Escolha: ${options.map((o) => o.label).join(" ou ")}; ou` : "Você pode"} encerrar a missão mantendo o trabalho parcial.`,
      payload: { why: reason, stuckTasks: failed.map((t) => t.id), stuckKeys: failed.map((t) => t.key), ...(failed.length ? { options } : {}), partial: partial.data },
    });
    await this.store.addEvent({ missionId: mission.id, type: "MISSION_BLOCKED", summary: reason });
    return this.store.updateMission(mission.id, { status: "AWAITING_APPROVAL", lastError: reason.slice(0, 1000), stage: null });
  }

  private async loadContext(): Promise<Ctx> {
    const agents = await this.store.listAgents();
    const tools = await this.store.listTools();
    const orchestrator = agents.find((a) => a.isOrchestrator);
    const reviewer = agents.find((a) => a.isReviewer);
    if (!orchestrator || !reviewer) {
      throw new Error("A corporação precisa de um orquestrador e de um revisor. Rode o seed (RUN_SEED=true).");
    }
    const planner = agents.find((a) => a.departmentSlug === "projetos") ?? orchestrator;
    return {
      agents,
      byId: new Map(agents.map((a) => [a.id, a])),
      bySlug: new Map(agents.map((a) => [a.slug, a])),
      tools: new Map(tools.map((t) => [t.slug, t])),
      orchestrator,
      planner,
      reviewer,
    };
  }
}

/** Tarefas A FAZER cujas dependências estão satisfeitas. */
export function readyTasks(tasks: TaskRecord[]): TaskRecord[] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return tasks.filter(
    (t) =>
      t.status === "TODO" &&
      t.dependsOn.every((d) => {
        const dep = byId.get(d);
        return dep !== undefined && TASK_SATISFIED_STATUSES.includes(dep.status);
      }),
  );
}

const round = (n: number, digits: number) => Math.round(n * 10 ** digits) / 10 ** digits;
