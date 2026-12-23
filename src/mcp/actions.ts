// Ações via MCP (servidor). Todas passam pelos mesmos caminhos da tela: a
// autorização do alvo, a aprovação humana e o portão de segurança continuam
// valendo. Merge, deploy, aceite de risco, exclusão e permissões NÃO existem aqui.
import { Prisma } from "@prisma/client";
import { prisma } from "@/persistence/db";
import {
  getCodeDelivery,
  getOrchestrator,
  providerInfo,
  runInBackground,
} from "@/lib/runtime";
import { ensureLlmSettings } from "@/lib/llm-server";
import { isMissionRunning } from "@/orchestrator/engine";
import {
  TERMINAL_MISSION_STATUSES,
  DEFAULT_MAX_ITERATIONS,
} from "@/domain/types";
import {
  assertTargetUsable,
  isScanRunning,
  runSecurityScan,
} from "@/security/runner";
import { retryAiAnalysis } from "@/security/ai-retry";
import { hasScope } from "./keys";
import type { McpCaller } from "./auth";
import { NotFound } from "./data";

export class Refused extends Error {}

export interface CreateMissionArgs {
  idempotencyKey: string;
  title: string;
  objective: string;
  context?: string;
  maxIterations?: number;
  maxCalls?: number;
  sensitive?: boolean;
  autonomy?: "RESTRICTED" | "SUPERVISED";
  repositoryId?: string;
  baseBranch?: string;
  start?: boolean;
}

async function event(
  missionId: string | null,
  type: string,
  summary: string,
  caller: McpCaller,
  data: Record<string, unknown> = {},
) {
  await prisma.event
    .create({
      data: {
        missionId,
        type,
        summary: summary.slice(0, 1000),
        data: {
          via: "mcp",
          key: caller.prefix,
          keyName: caller.keyName,
          ...data,
        },
      },
    })
    .catch(() => undefined);
}

/**
 * Cria a missão uma vez por chave de idempotência: repetir a chamada devolve a
 * mesma missão. Chave de escrita: autonomia sempre RESTRITA (o plano espera a
 * aprovação humana); só a chave de administração pode pedir SUPERVISIONADA.
 */
export async function createMission(caller: McpCaller, a: CreateMissionArgs) {
  const existing = await prisma.mcpIdempotency.findUnique({
    where: {
      keyId_idemKey: { keyId: caller.keyId, idemKey: a.idempotencyKey },
    },
  });
  if (existing) {
    const m = await prisma.mission.findUnique({
      where: { id: existing.missionId },
      select: { id: true, status: true, title: true },
    });
    return {
      missionId: existing.missionId,
      created: false,
      reused: true,
      status: m?.status ?? "removida",
      title: m?.title ?? null,
    };
  }
  const autonomy = hasScope(caller.scopes, "agenthub:admin")
    ? (a.autonomy ?? "RESTRICTED")
    : "RESTRICTED";
  await ensureLlmSettings();
  if (a.repositoryId) {
    const repo = await prisma.repository.findUnique({
      where: { id: a.repositoryId },
      select: { id: true },
    });
    if (!repo) throw new NotFound("Projeto não encontrado.");
  }
  const mission = await getOrchestrator().createMission({
    title: a.title,
    objective: a.objective,
    context: a.context ?? "",
    autonomy,
    sensitive: !!a.sensitive,
    maxIterations: a.maxIterations ?? DEFAULT_MAX_ITERATIONS,
    ...(a.maxCalls ? { ceilings: { maxCalls: a.maxCalls } } : {}),
  });
  try {
    await prisma.mcpIdempotency.create({
      data: {
        keyId: caller.keyId,
        idemKey: a.idempotencyKey,
        tool: "agenthub_create_mission",
        missionId: mission.id,
      },
    });
  } catch (e) {
    // Corrida: outra chamada com a mesma chave chegou antes. Desfaz esta e devolve a outra.
    await prisma.mission
      .delete({ where: { id: mission.id } })
      .catch(() => undefined);
    if (
      e instanceof Prisma.PrismaClientKnownRequestError &&
      e.code === "P2002"
    ) {
      const won = await prisma.mcpIdempotency.findUnique({
        where: {
          keyId_idemKey: { keyId: caller.keyId, idemKey: a.idempotencyKey },
        },
      });
      if (won)
        return {
          missionId: won.missionId,
          created: false,
          reused: true,
          status: "existente",
          title: null,
        };
    }
    throw e;
  }
  if (a.repositoryId) {
    try {
      await getCodeDelivery().createWorkspace({
        missionId: mission.id,
        title: mission.title,
        repositoryId: a.repositoryId,
        baseBranch: a.baseBranch ?? null,
        isSimulated: providerInfo().isMock,
      });
    } catch (e) {
      await prisma.mcpIdempotency.deleteMany({
        where: { missionId: mission.id },
      });
      await prisma.mission
        .delete({ where: { id: mission.id } })
        .catch(() => undefined);
      throw new Refused(
        `Não foi possível preparar o workspace: ${(e as Error).message}`,
      );
    }
  }
  await event(
    mission.id,
    "MCP_MISSION_CREATED",
    `Missão criada via MCP (${caller.keyName}): ${mission.title}`,
    caller,
    { autonomy },
  );
  const start = a.start ?? true;
  if (start) runInBackground(mission.id);
  return {
    missionId: mission.id,
    created: true,
    reused: false,
    status: start ? "iniciando" : mission.status,
    autonomy,
    note:
      autonomy === "RESTRICTED"
        ? "Autonomia restrita: o plano fica aguardando aprovação humana em Aprovações antes de qualquer execução."
        : "Autonomia supervisionada: ações sensíveis e merge continuam exigindo aprovação humana.",
  };
}

async function missionOr404(id: string) {
  const m = await prisma.mission.findUnique({
    where: { id },
    select: { id: true, status: true, title: true, resumeAt: true },
  });
  if (!m) throw new NotFound("Missão não encontrada.");
  return m;
}

export async function pauseMission(
  caller: McpCaller,
  missionId: string,
  note?: string,
) {
  const m = await missionOr404(missionId);
  if (TERMINAL_MISSION_STATUSES.includes(m.status))
    throw new Refused("A missão já foi encerrada.");
  const r = await getOrchestrator().pauseByUser(missionId, caller.actor, note);
  return {
    missionId,
    status: r.status,
    note: "A missão termina a etapa em andamento e para. Use agenthub_resume_mission para continuar.",
  };
}

export async function resumeMission(caller: McpCaller, missionId: string) {
  const m = await missionOr404(missionId);
  if (TERMINAL_MISSION_STATUSES.includes(m.status))
    throw new Refused("A missão já foi encerrada.");
  if (isMissionRunning(missionId))
    return {
      missionId,
      status: m.status,
      resumed: false,
      note: "A missão já está rodando.",
    };
  const pending = await prisma.approval.count({
    where: { missionId, status: "PENDING", kind: { not: "SENSITIVE_ACTION" } },
  });
  if (pending) {
    return {
      missionId,
      status: m.status,
      resumed: false,
      note: "Há decisão humana pendente em Aprovações: a missão só continua depois dela (o MCP não aprova).",
    };
  }
  if (m.status === "PAUSED")
    await prisma.mission.update({
      where: { id: missionId },
      data: { waitReason: null, resumeAt: null },
    });
  await event(
    missionId,
    "MCP_MISSION_RESUMED",
    `Missão retomada via MCP (${caller.keyName}).`,
    caller,
  );
  runInBackground(missionId);
  return { missionId, resumed: true, status: "retomando" };
}

export async function cancelMission(caller: McpCaller, missionId: string) {
  const m = await missionOr404(missionId);
  if (TERMINAL_MISSION_STATUSES.includes(m.status))
    throw new Refused("A missão já foi encerrada.");
  const r = await getOrchestrator().cancelMission(missionId, caller.actor);
  return {
    missionId,
    status: r.status,
    note: "O trabalho feito até aqui continua disponível (entrega parcial).",
  };
}

/** Dispara a checagem de segurança num alvo: sem autorização válida, recusa (mesma regra da tela). */
export async function runSecurityCheck(
  caller: McpCaller,
  a: { targetId: string; profile: "quick" | "full" | "code" },
) {
  const t = await prisma.securityTarget.findUnique({
    where: { id: a.targetId },
    select: { id: true, repositoryId: true, archivedAt: true },
  });
  if (!t || t.archivedAt) throw new NotFound("Alvo não encontrado.");
  if (!t.repositoryId)
    throw new Refused("O alvo não está ligado a um projeto.");
  try {
    await assertTargetUsable(t.id, t.repositoryId, a.profile);
  } catch (e) {
    throw new Refused((e as Error).message);
  }
  if (isScanRunning(`repo:${t.repositoryId}`))
    throw new Refused("Já há um teste de segurança rodando neste projeto.");
  const scanId = await new Promise<string>((resolve, reject) => {
    runSecurityScan({
      kind: "MANUAL",
      trigger: "manual",
      repositoryId: t.repositoryId,
      missionId: null,
      actor: caller.actor,
      targetId: t.id,
      profile: a.profile,
      onCreated: resolve,
    }).catch(reject);
  }).catch((e) => {
    throw new Refused((e as Error).message);
  });
  await event(
    null,
    "MCP_SECURITY_CHECK",
    `Checagem de segurança (${a.profile}) iniciada via MCP (${caller.keyName}).`,
    caller,
    { scanId, targetId: t.id },
  );
  return {
    scanId,
    started: true,
    profile: a.profile,
    note: "Acompanhe com agenthub_get_security_run. Crítico/alto continua bloqueando a entrega; o resultado só é 'aprovado' com a análise de IA concluída.",
  };
}

export async function retryAi(caller: McpCaller, scanId: string) {
  const s = await prisma.securityScan.findUnique({
    where: { id: scanId },
    select: { aiStatus: true },
  });
  if (!s) throw new NotFound("Execução de segurança não encontrada.");
  if (s.aiStatus !== "pending")
    throw new Refused("Esta execução não tem análise de IA pendente.");
  const r = await retryAiAnalysis(scanId, caller.actor, { manual: true });
  return { scanId, ...r };
}

/**
 * Pede uma decisão humana sobre uma missão. Não executa nada: a missão em
 * andamento para ao fim da etapa e espera a decisão em Aprovações.
 */
export async function requestApproval(
  caller: McpCaller,
  a: { missionId: string; title: string; reason: string },
) {
  const m = await missionOr404(a.missionId);
  if (TERMINAL_MISSION_STATUSES.includes(m.status))
    throw new Refused("A missão já foi encerrada.");
  const open = await prisma.approval.count({
    where: { missionId: a.missionId, status: "PENDING", kind: "MCP_REQUEST" },
  });
  if (open >= 3)
    throw new Refused(
      "Esta missão já tem 3 pedidos via MCP aguardando decisão.",
    );
  const approval = await prisma.approval.create({
    data: {
      missionId: a.missionId,
      kind: "MCP_REQUEST",
      title: `[MCP · ${caller.keyName}] ${a.title}`.slice(0, 200),
      reason: a.reason.slice(0, 2000),
      payload: { via: "mcp", key: caller.prefix, keyName: caller.keyName },
    },
  });
  if (m.status === "RUNNING" || m.status === "PLANNING")
    await prisma.mission.update({
      where: { id: a.missionId },
      data: { status: "AWAITING_APPROVAL" },
    });
  await event(
    a.missionId,
    "APPROVAL_REQUESTED",
    `Pedido de decisão via MCP (${caller.keyName}): ${a.title}`,
    caller,
    { approvalId: approval.id },
  );
  return {
    approvalId: approval.id,
    status: "PENDING",
    note: "Aguardando decisão humana em Aprovações. O MCP não aprova nem recusa.",
  };
}
