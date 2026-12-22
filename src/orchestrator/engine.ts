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
import { checkMissionGuards, TimeoutError, withTimeout, type GuardViolation } from "./guards";
import { approvalRequiredForTool, canUseTool } from "./policy";
import {
  agentSystemPrompt,
  consolidatePrompt,
  executePrompt,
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
  ): Promise<DecisionResult> {
    const approval = await this.store.getApproval(approvalId);
    if (!approval) throw new Error("Aprovação não encontrada");
    if (approval.status !== "PENDING") throw new Error("Esta aprovação já foi decidida");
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
            return this.consolidate(mission, tasks, ctx);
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

    const res = await this.call({
      mission,
      agent: ctx.planner,
      kind: "PLAN",
      purpose: "plan",
      attempt: 1,
      prompt: planPrompt(mission, ctx.agents, [...ctx.tools.values()]),
      hints: { title: mission.title, objective: mission.objective },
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
    const res = await this.call({
      mission,
      agent,
      taskId: task.id,
      kind: "EXECUTE",
      purpose: "execute",
      attempt,
      timeoutMs: task.timeoutMs,
      prompt: executePrompt(mission, task, deps, tool),
      hints: {
        agentName: agent.name,
        taskKey: task.key,
        taskTitle: task.title,
        taskDescription: task.description,
        acceptanceCriteria: task.acceptanceCriteria,
        toolName: tool?.name,
        attempt,
        reviewNotes: task.reviewNotes,
      },
    });
    await this.store.setAgentStatus(agent.id, "ONLINE");

    if (!res.ok) {
      await this.retryOrFail(mission, task, attempt, `${res.timeout ? "Timeout" : "Erro"} na execução: ${res.error}`);
      return;
    }

    let output = res.text;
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
