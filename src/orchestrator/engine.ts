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
import { TASK_SATISFIED_STATUSES, TERMINAL_MISSION_STATUSES } from "@/domain/types";
import type { LLMProvider, LLMPurpose } from "@/providers/types";
import type { Store } from "@/persistence/store";
import { getToolExecutor } from "@/tools/executor";
import { MAX_REVIEW_ROUNDS, type CodeDeliveryPort, type WorkspaceInfo } from "@/code/port";
import type { GateVerdict, SecurityPort } from "@/security/port";
import { parseRedTeam, parseTriage, redTeamPrompt, triagePrompt, type GateItem, type RedTeamResult, type TriageResult } from "@/security/ai";
import { ownerFor, SEVERITY_LABEL } from "@/security/types";
import { checkMissionGuards, TimeoutError, withTimeout, type GuardViolation } from "./guards";
import { approvalRequiredForTool, canUseTool } from "./policy";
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
}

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
      maxIterations: input.maxIterations ?? this.opts.defaultMaxIterations ?? 20,
      provider: this.provider.id,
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
    const p = this.drive(missionId).finally(() => inFlight.delete(missionId));
    inFlight.set(missionId, p);
    return p;
  }

  /** Registra a decisão do usuário. Não retoma sozinho: chame runMission se resume=true. */
  async decideApproval(
    approvalId: string,
    decision: "APPROVED" | "REJECTED",
    note?: string,
    /** quem decidiu (e-mail do usuário), registrado na atividade */
    actor?: string,
    /** só para entregas de código (MERGE) */
    opts: { action?: DeliveryAction; acceptRisk?: boolean } = {},
  ): Promise<DecisionResult> {
    const approval = await this.store.getApproval(approvalId);
    if (!approval) throw new Error("Aprovação não encontrada");
    if (approval.status !== "PENDING") throw new Error("Esta aprovação já foi decidida");
    if (approval.kind === "MERGE") return this.decideDelivery(approval, decision, note, actor, opts);
    const updated = await this.store.updateApproval(approvalId, {
      status: decision,
      decisionNote: note?.trim() || null,
      decidedAt: new Date(),
    });
    const missionId = approval.missionId;
    const approved = decision === "APPROVED";
    const p = approval.payload ?? {};
    let failMission: string | null = null;

    switch (approval.kind) {
      case "PLAN":
        if (!approved) {
          await this.store.updateMission(missionId, { status: "CANCELLED" });
          await this.store.addEvent({ missionId, type: "MISSION_CANCELLED", summary: "Plano recusado pelo usuário." });
        }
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
          await this.store.updateMission(missionId, {
            costLimitUsd: Number(p.suggestedCostLimitUsd),
            tokenLimit: Number(p.suggestedTokenLimit),
          });
        } else failMission = "Usuário não autorizou aumento de orçamento.";
        break;
      case "ITERATION_LIMIT":
        if (approved) {
          await this.store.updateMission(missionId, { maxIterations: Number(p.suggestedMaxIterations) });
        } else failMission = "Usuário não autorizou mais iterações.";
        break;
      case "BLOCKED":
        if (approved) {
          for (const t of await this.store.listTasks(missionId)) {
            if (t.status === "FAILED") await this.store.updateTask(t.id, { status: "TODO", attempts: 0 });
          }
        } else failMission = "Usuário encerrou a missão travada.";
        break;
      case "SECURITY_FIX":
        // Aprovar: a rota cria o workspace e a missão roda a tarefa de correção já criada.
        if (!approved) {
          await this.store.updateMission(missionId, { status: "CANCELLED", completedAt: new Date() });
          await this.store.addEvent({ missionId, type: "MISSION_CANCELLED", summary: "Correção de segurança recusada: os achados continuam abertos no painel de Segurança." });
        }
        break;
    }

    if (failMission) {
      await this.store.updateMission(missionId, { status: "FAILED" });
      await this.store.addEvent({ missionId, type: "MISSION_FAILED", summary: failMission });
    }

    await this.store.addEvent({
      missionId,
      taskId: approval.taskId,
      type: "APPROVAL_DECIDED",
      summary: `${approved ? "Aprovado" : "Recusado"}${actor ? ` por ${actor}` : ""}: ${approval.title}`,
      data: { kind: approval.kind, note: note ?? null, by: actor ?? null },
    });

    let mission = (await this.store.getMission(missionId))!;
    const stillPending = await this.store.listApprovals({ missionId, status: "PENDING" });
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
    const mission = await this.store.updateMission(missionId, { status: "CANCELLED", completedAt: new Date() });
    return { approval: updated, mission, resume: false };
  }

  // ------------------------------------------------------------------
  // Loop principal
  // ------------------------------------------------------------------

  private async drive(missionId: string): Promise<MissionRecord> {
    let mission = await this.store.getMission(missionId);
    if (!mission) throw new Error("Missão não encontrada");
    if (TERMINAL_MISSION_STATUSES.includes(mission.status)) return mission;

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
      });

      for (;;) {
        mission = (await this.store.getMission(missionId))!;
        if (mission.status !== "RUNNING") return mission; // cancelada/alterada por fora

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
        // Tarefas prontas são independentes entre si: rodam em paralelo.
        await Promise.all(ready.map((t) => this.executeTask(mission!, t, tasks, ctx)));
      }
    } catch (err) {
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
    await this.store.updateMission(mission.id, { status: "PLANNING" });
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
    await this.store.updateTask(task.id, { status: "IN_PROGRESS", attempts: attempt });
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

    await this.store.updateTask(task.id, { status: "IN_REVIEW", output });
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
      await this.store.updateTask(task.id, { reviewNotes: verdict.notes });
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
    try {
      const start = await sec.startGate({ missionId: mission.id, simulate: this.provider.isMock, rexId: rex?.id ?? null });
      if (!start) return null;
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
        type: verdict.blocking.length ? "SECURITY_GATE_BLOCKED" : "SECURITY_GATE_PASSED",
        summary: verdict.blocking.length
          ? `Portão de segurança: ${verdict.blocking.length} achado(s) crítico/alto aberto(s) (${verdict.blocking.map((b) => `${SEVERITY_LABEL[b.severity]}: ${b.title}`).slice(0, 3).join("; ")}).`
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
    const startedAt = new Date();
    const model = !p.agent.model || p.agent.model.startsWith("mock") ? this.provider.defaultModel : p.agent.model;
    const base = {
      missionId: p.mission.id,
      taskId: p.taskId ?? null,
      agentId: p.agent.id,
      kind: p.kind,
      attempt: p.attempt,
      provider: this.provider.id,
      model,
      isMock: this.provider.isMock,
      startedAt,
    };
    try {
      const res = await withTimeout(p.timeoutMs ?? this.taskTimeoutMs, (signal) =>
        this.provider.complete({
          purpose: p.purpose,
          model,
          system: agentSystemPrompt(p.agent),
          prompt: p.prompt,
          hints: p.hints,
          signal,
        }),
      );
      const finishedAt = new Date();
      await this.store.addRun({
        ...base,
        model: res.model,
        status: "SUCCESS",
        inputTokens: res.inputTokens,
        outputTokens: res.outputTokens,
        costUsd: res.costUsd,
        durationMs: finishedAt.getTime() - startedAt.getTime(),
        output: res.text.slice(0, 20_000),
        finishedAt,
      });
      await this.store.addMissionUsage(p.mission.id, res.inputTokens + res.outputTokens, res.costUsd);
      return { ok: true, text: res.text };
    } catch (err) {
      const timeout = err instanceof TimeoutError;
      const error = err instanceof Error ? err.message : String(err);
      const finishedAt = new Date();
      await this.store.addRun({
        ...base,
        status: timeout ? "TIMEOUT" : "FAILED",
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        durationMs: finishedAt.getTime() - startedAt.getTime(),
        error,
        finishedAt,
      });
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

  private async raiseGuard(mission: MissionRecord, v: GuardViolation, ctx: Ctx): Promise<MissionRecord> {
    const payload =
      v.kind === "BUDGET"
        ? {
            currentCostUsd: mission.totalCostUsd,
            currentTokens: mission.totalTokens,
            suggestedCostLimitUsd: round(Math.max(mission.costLimitUsd, mission.totalCostUsd) * 1.5, 4),
            suggestedTokenLimit: Math.ceil(Math.max(mission.tokenLimit, mission.totalTokens) * 1.5),
          }
        : { suggestedMaxIterations: mission.maxIterations + Math.max(5, Math.ceil(mission.maxIterations / 2)) };
    await this.store.createApproval({
      missionId: mission.id,
      requestedById: ctx.orchestrator.id,
      kind: v.kind,
      title: v.kind === "BUDGET" ? "Orçamento da missão atingido" : "Limite de iterações atingido",
      reason: `${v.message} A missão foi pausada. Aprovar aumenta o limite e retoma; recusar encerra a missão.`,
      payload,
    });
    await this.store.addEvent({ missionId: mission.id, type: "GUARD_TRIGGERED", summary: v.message, data: payload });
    return this.store.updateMission(mission.id, { status: "AWAITING_APPROVAL" });
  }

  private async block(mission: MissionRecord, ctx: Ctx, reason: string): Promise<MissionRecord> {
    await this.store.createApproval({
      missionId: mission.id,
      requestedById: ctx.orchestrator.id,
      kind: "BLOCKED",
      title: `Missão "${mission.title}" travou`,
      reason: `${reason} Aprovar tenta novamente as tarefas que falharam; recusar encerra a missão.`,
    });
    await this.store.addEvent({ missionId: mission.id, type: "MISSION_BLOCKED", summary: reason });
    return this.store.updateMission(mission.id, { status: "AWAITING_APPROVAL" });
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
