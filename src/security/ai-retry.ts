// Fila de reanálise do Rex/Bia: execuções de segurança que fecharam sem a
// análise de IA voltam a tentar sozinhas (backoff, respeitando o reset do
// provedor, com limite de tentativas) e pelo botão "Tentar novamente agora".
// Cada reanálise gera uma NOVA versão do PDF; as antigas ficam no histórico.
// Nunca usa modelo pago sem as regras de sempre (ALLOW_PAID_MODELS, orçamento,
// aprovação): o roteador pula o pago e registra o bloqueio. SOMENTE NO SERVIDOR.
import type { Prisma } from "@prisma/client";
import { prisma } from "@/persistence/db";
import { RUNNER_ID } from "@/cluster/identity";
import { acquireLease, releaseLease } from "@/cluster/lease";
import { PrismaStore } from "@/persistence/prisma-store";
import { agentSystemPrompt } from "@/orchestrator/prompts";
import { ensureLlmSettings } from "@/lib/llm-server";
import { getSecurityService, serverProvider } from "@/lib/runtime";
import { sharedRegistry } from "@/providers/control";
import { PROVIDERS, type ProviderId } from "@/providers/catalog";
import { currentLlmConfig } from "@/providers/settings";
import type { LLMProvider } from "@/providers/types";
import {
  parseRedTeam,
  parseTriage,
  redTeamPrompt,
  triagePrompt,
  type RedTeamResult,
  type TriageResult,
} from "./ai";
import { MAX_AI_ATTEMPTS, readAnalysis } from "./ai-status";
import { gateItem } from "./service";

const g = globalThis as unknown as { __agenthubAiRetry?: Set<string> };
const busy = (g.__agenthubAiRetry ??= new Set<string>());

/** Até quando todos os gratuitos com chave estão com o breaker aberto (null = algum livre). */
function allFreeBlockedUntil(now = Date.now()): number | null {
  const cfg = currentLlmConfig();
  const reg = sharedRegistry();
  const free = (Object.keys(PROVIDERS) as ProviderId[]).filter(
    (id) => PROVIDERS[id].kind === "free" && cfg.keys[id],
  );
  if (!free.length) return null;
  let min = Infinity;
  for (const id of free) {
    const b = reg.state(id);
    if (!b) return null;
    if (b.kind === "misconfigured") continue;
    min = Math.min(min, b.until);
  }
  return Number.isFinite(min) && min > now ? min : null;
}

async function agentIds() {
  const agents = await prisma.agent.findMany({
    where: { slug: { in: ["rex", "bia", "kai", "otto"] } },
    select: { id: true, slug: true },
  });
  const by = Object.fromEntries(agents.map((a) => [a.slug, a.id])) as Record<
    string,
    string | undefined
  >;
  return {
    rex: by.rex ?? null,
    bia: by.bia ?? null,
    kai: by.kai ?? null,
    otto: by.otto ?? null,
  };
}

async function ask(
  provider: LLMProvider,
  slug: "rex" | "bia",
  purpose: "red_team" | "triage",
  prompt: string,
  hints: Record<string, unknown>,
  missionId: string | null,
) {
  const agent = (await new PrismaStore(prisma).listAgents()).find(
    (a) => a.slug === slug,
  );
  const system = agent
    ? agentSystemPrompt(agent)
    : `Você é ${slug === "rex" ? "Rex (Red Team)" : "Bia (Blue Team)"} do AgentHub. Responda em português do Brasil.`;
  const model =
    !agent?.model || agent.model.startsWith("mock")
      ? provider.defaultModel
      : agent.model;
  return provider.complete({
    purpose,
    model: provider.isMock ? model : undefined,
    system,
    prompt,
    hints,
    maxTokens: 4000,
    missionId: missionId ?? undefined,
    signal: AbortSignal.timeout(Number(process.env.TASK_TIMEOUT_MS) || 60_000),
    agentSlug: slug,
    validate:
      purpose === "red_team"
        ? (t) => void parseRedTeam(t)
        : (t) => void parseTriage(t),
  });
}

export interface RetryOutcome {
  ok: boolean;
  status: string;
  message: string;
  nextRetryAt: Date | null;
}

/**
 * Refaz o que faltou da análise de IA de uma execução (Rex e/ou Bia) e fecha
 * de novo, sem mexer na data original. manual=true: botão (passa do limite de
 * tentativas automáticas e ignora a espera agendada).
 */
export async function retryAiAnalysis(
  scanId: string,
  by: string,
  opts: { manual?: boolean } = {},
): Promise<RetryOutcome> {
  if (busy.has(scanId))
    return {
      ok: false,
      status: "busy",
      message: "A reanálise desta execução já está rodando.",
      nextRetryAt: null,
    };
  // Entre hosts: trava por execução (o botão em um host e a fila em outro não reanalisam juntos).
  const leaseName = `security:ai-retry:${scanId}`;
  if (!(await acquireLease(prisma, leaseName, RUNNER_ID, 15 * 60_000).catch(() => true)))
    return {
      ok: false,
      status: "busy",
      message: "A reanálise desta execução já está rodando em outro worker.",
      nextRetryAt: null,
    };
  busy.add(scanId);
  const sec = getSecurityService();
  try {
    const scan = await prisma.securityScan.findUnique({
      where: { id: scanId },
      include: { repository: true },
    });
    if (!scan)
      return {
        ok: false,
        status: "not_found",
        message: "Execução não encontrada.",
        nextRetryAt: null,
      };
    if (scan.status === "RUNNING")
      return {
        ok: false,
        status: "running",
        message: "A execução ainda está rodando.",
        nextRetryAt: null,
      };
    if (scan.status === "STOPPED" || scan.status === "ERROR")
      return {
        ok: false,
        status: "not_pending",
        message: "Execução interrompida ou com erro: rode a checagem de novo.",
        nextRetryAt: null,
      };
    if (
      scan.aiStatus !== "pending" &&
      !(opts.manual && scan.aiStatus === "deterministic")
    )
      return {
        ok: false,
        status: "not_pending",
        message: "Não há análise de IA pendente nesta execução.",
        nextRetryAt: null,
      };
    // Portão de entrega: se já existe execução mais nova no mesmo escopo, esta foi substituída.
    if (scan.workspaceId) {
      const newer = await prisma.securityScan.findFirst({
        where: {
          workspaceId: scan.workspaceId,
          startedAt: { gt: scan.startedAt },
        },
        select: { id: true },
      });
      if (newer) {
        await prisma.securityScan.update({
          where: { id: scanId },
          data: { aiStatus: "superseded", aiNextRetryAt: null },
        });
        return {
          ok: false,
          status: "superseded",
          message:
            "Há uma execução mais nova desta entrega: ela vale no lugar desta.",
          nextRetryAt: null,
        };
      }
      // A missão ainda vai refazer o portão (pausada por cota/rodando): não disputa a cota com ela.
      const m = scan.missionId
        ? await prisma.mission.findUnique({
            where: { id: scan.missionId },
            select: { status: true },
          })
        : null;
      if (
        !opts.manual &&
        m &&
        (m.status === "RUNNING" ||
          m.status === "PAUSED" ||
          m.status === "PLANNING")
      ) {
        const at = new Date(Date.now() + 10 * 60_000);
        await prisma.securityScan.update({
          where: { id: scanId },
          data: { aiNextRetryAt: at },
        });
        return {
          ok: false,
          status: "deferred",
          message: "A missão desta entrega ainda vai refazer o portão.",
          nextRetryAt: at,
        };
      }
    }
    const a = readAnalysis(scan.aiAnalysis);
    if (!opts.manual && a.attempts >= MAX_AI_ATTEMPTS) {
      await prisma.securityScan.update({
        where: { id: scanId },
        data: { aiNextRetryAt: null },
      });
      return {
        ok: false,
        status: "exhausted",
        message: "Tentativas automáticas esgotadas.",
        nextRetryAt: null,
      };
    }
    // Todos os gratuitos com breaker aberto: espera sem gastar tentativa.
    await ensureLlmSettings();
    const blockedUntil = allFreeBlockedUntil();
    if (blockedUntil && !opts.manual) {
      const at = new Date(blockedUntil + 30_000);
      await prisma.securityScan.update({
        where: { id: scanId },
        data: {
          aiNextRetryAt: at,
          aiAnalysis: {
            ...a,
            nextRetryAt: at.toISOString(),
            retrySource: "provider",
          } as unknown as Prisma.InputJsonValue,
        },
      });
      return {
        ok: false,
        status: "waiting",
        message: "Todos os provedores gratuitos estão em espera de cota.",
        nextRetryAt: at,
      };
    }

    let provider: LLMProvider;
    try {
      provider = serverProvider();
    } catch (e) {
      provider = null as unknown as LLMProvider;
      await sec.noteAiFailure(scanId, e);
    }
    a.attempts += 1;
    a.decision =
      a.decision?.kind === "deterministic" && opts.manual ? null : a.decision;
    a.history = [
      ...a.history,
      {
        at: new Date().toISOString(),
        by,
        action: opts.manual ? "retry:manual" : "retry:auto",
        note: `tentativa ${a.attempts}`,
      },
    ].slice(-30);
    a.cause = null;
    a.providerRetryAt = null;
    await prisma.securityScan.update({
      where: { id: scanId },
      data: {
        aiStatus: "pending",
        aiAnalysis: a as unknown as Prisma.InputJsonValue,
      },
    });
    const ids = await agentIds();
    const scope = scan.workspaceId
      ? { workspaceId: scan.workspaceId }
      : { repositoryId: scan.repositoryId, workspaceId: null };
    let cost = 0;

    if (provider && a.rex.status === "pending") {
      await sec.queueRexRetest(scanId);
      const seen = await prisma.securityFinding.findMany({
        where: { lastSeenScanId: scanId, tool: { not: "rex" } },
      });
      const retest = await prisma.securityFinding.findMany({
        where: { ...scope, tool: "rex", status: "AWAITING_RETEST" },
      });
      const snap = (scan.targetSnapshot ?? null) as { url?: string } | null;
      let result: RedTeamResult | null = null;
      let note: string | undefined;
      try {
        const res = await ask(
          provider,
          "rex",
          "red_team",
          redTeamPrompt({
            missionTitle: scan.missionId
              ? `entrega da missão ${scan.missionId} (reanálise)`
              : `projeto ${scan.repository?.name ?? "projeto"} (reanálise)`,
            objective: scan.repository?.description ?? "",
            patch: "",
            files: a.files,
            toolReport: seen
              .map(
                (f) =>
                  `- [${f.severity}] (${f.tool}) ${f.title} @ ${f.location}`,
              )
              .join("\n"),
            retest: retest.map(gateItem),
            target: snap?.url ?? null,
            deep: scan.kind === "MONTHLY",
          }),
          {
            patch: "",
            retest: retest.map((f) => ({
              id: f.id,
              title: f.title,
              location: f.location,
            })),
            deep: scan.kind === "MONTHLY",
            files: a.files,
          },
          scan.missionId,
        );
        cost += res.costUsd;
        result = parseRedTeam(res.text);
      } catch (e) {
        note = (e as Error).message;
        await sec.noteAiFailure(scanId, e);
      }
      await sec.recordRedTeam({ scanId, result, note, rexId: ids.rex });
      await sec.setPhase(
        scanId,
        "red_team",
        result ? "done" : "error",
        result
          ? `reanálise: ${result.findings.length} achado(s) novo(s), ${result.retest.length} retestado(s)`
          : `reanálise não concluiu: ${note ?? "erro"}`,
      );
    }

    const items = await sec.untriaged(scanId);
    if (provider && items.length) {
      let result: TriageResult | null = null;
      let note: string | undefined;
      try {
        const res = await ask(
          provider,
          "bia",
          "triage",
          triagePrompt({
            scope: scan.repository?.name ?? "projeto",
            items,
            deep: scan.kind === "MONTHLY",
          }),
          { items },
          scan.missionId,
        );
        cost += res.costUsd;
        result = parseTriage(res.text);
      } catch (e) {
        note = (e as Error).message;
        await sec.noteAiFailure(scanId, e);
      }
      await sec.applyTriage({
        scanId,
        result,
        note,
        biaId: ids.bia,
        owners: { kai: ids.kai, otto: ids.otto },
      });
      await sec.setPhase(
        scanId,
        "triage",
        result ? "done" : "error",
        result
          ? `reanálise: ${result.decisions.length} decisão(ões) da Bia`
          : `reanálise não concluiu: ${note ?? "erro"}`,
      );
    }
    if (cost)
      await prisma.securityScan.update({
        where: { id: scanId },
        data: { costUsd: { increment: cost } },
      });

    const v = await sec.finishScan(scanId, { reanalysis: true });
    const after = await prisma.securityScan.findUniqueOrThrow({
      where: { id: scanId },
      select: { aiStatus: true, aiNextRetryAt: true, aiAnalysis: true },
    });
    const done = after.aiStatus === "done";
    await sec
      .generateReport(
        scanId,
        done
          ? `AgentHub (reanálise de IA, por ${by})`
          : `AgentHub (reanálise sem sucesso, por ${by})`,
      )
      .catch((e) =>
        console.error("[seguranca] PDF da reanálise:", (e as Error).message),
      );
    await prisma.event.create({
      data: {
        missionId: scan.missionId,
        type: done ? "SECURITY_AI_RETRY_DONE" : "SECURITY_AI_RETRY_FAILED",
        summary: done
          ? `Reanálise de IA da execução de segurança concluída (${by}): ${v.blocking.length ? `${v.blocking.length} crítico/alto aberto(s)` : "sem crítico/alto aberto"}. Novo PDF gerado; o anterior fica no histórico.`
          : `Reanálise de IA (${by}) não concluiu: ${readAnalysis(after.aiAnalysis).reason ?? "provedores indisponíveis"}.${after.aiNextRetryAt ? " Nova tentativa agendada." : " Tentativas automáticas esgotadas."}`,
      },
    });
    // Entrega que esperava a análise: refaz os artefatos retidos.
    if (done && scan.workspaceId && !v.blocking.length) {
      const ws = await prisma.missionWorkspace.findUnique({
        where: { id: scan.workspaceId },
      });
      if (ws?.status === "AWAITING_APPROVAL" && scan.missionId) {
        const m = await prisma.mission.findUnique({
          where: { id: scan.missionId },
        });
        const { getCodeDelivery } = await import("@/lib/runtime");
        if (m)
          await getCodeDelivery()
            .generateArtifacts(scan.missionId, m.title)
            .catch(() => undefined);
      }
    }
    return {
      ok: done,
      status: after.aiStatus,
      message: done
        ? "Análise de IA concluída. Novo PDF gerado."
        : `A análise ainda não concluiu: ${readAnalysis(after.aiAnalysis).reason ?? "provedores indisponíveis"}.`,
      nextRetryAt: after.aiNextRetryAt,
    };
  } finally {
    busy.delete(scanId);
    await releaseLease(prisma, leaseName, RUNNER_ID).catch(() => undefined);
  }
}

/**
 * Laço da fila (chamado a cada 30 s): reanalisa o que venceu, uma execução por vez.
 * Com vários hosts, só quem segura a trava "security:ai-retry-queue" roda a volta.
 */
export async function resumeAiRetries(now = new Date()): Promise<number> {
  const held = await acquireLease(prisma, "security:ai-retry-queue", RUNNER_ID, 45_000).catch(() => true);
  if (!held) return 0;
  const due = await prisma.securityScan.findMany({
    where: { aiStatus: "pending", aiNextRetryAt: { lte: now } },
    orderBy: { aiNextRetryAt: "asc" },
    take: 3,
    select: { id: true },
  });
  let n = 0;
  for (const s of due) {
    const r = await retryAiAnalysis(s.id, "fila automática").catch((e) => {
      console.error("[seguranca] reanálise:", (e as Error).message);
      return null;
    });
    if (r?.ok) n++;
    // Um provedor ainda sem cota: não insiste nas outras desta rodada.
    if (r && (r.status === "waiting" || r.status === "pending")) break;
  }
  return n;
}
