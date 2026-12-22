// Execuções de segurança fora do fluxo da missão: "Rodar agora" (por projeto ou
// por entrega), testes regulares agendados e checagem de release. O Rex e a Bia
// entram pela IA (MockProvider no modo simulação); o resto é ferramenta.
// SOMENTE NO SERVIDOR.
import { prisma } from "@/persistence/db";
import { PrismaStore } from "@/persistence/prisma-store";
import type { LLMProvider } from "@/providers/types";
import { getCodeDelivery, getSecurityService, serverProvider } from "@/lib/runtime";
import { ensureLlmSettings } from "@/lib/llm-server";
import { agentSystemPrompt } from "@/orchestrator/prompts";
import { parseRedTeam, parseTriage, redTeamPrompt, triagePrompt, type RedTeamResult, type TriageResult } from "./ai";
import { PrismaSecurity } from "./service";
import { isBlocking, SEVERITY_LABEL, type ScanKind } from "./types";

const g = globalThis as unknown as { __agenthubSecurityRuns?: Set<string> };
const running = (g.__agenthubSecurityRuns ??= new Set<string>());

export function getSecurity(): PrismaSecurity {
  return getSecurityService();
}

export function isScanRunning(key: string) {
  return running.has(key);
}

async function agentIds() {
  const agents = await prisma.agent.findMany({ where: { slug: { in: ["rex", "bia", "kai", "otto", "atlas"] } }, select: { id: true, slug: true } });
  const by = Object.fromEntries(agents.map((a) => [a.slug, a.id])) as Record<string, string | undefined>;
  return { rex: by.rex ?? null, bia: by.bia ?? null, kai: by.kai ?? null, otto: by.otto ?? null, atlas: by.atlas ?? null };
}

async function setStatus(ids: (string | null)[], status: "WORKING" | "ONLINE") {
  const list = ids.filter((x): x is string => !!x);
  if (list.length) await prisma.agent.updateMany({ where: { id: { in: list } }, data: { status } });
}

async function ask(provider: LLMProvider, slug: "rex" | "bia", purpose: "red_team" | "triage", prompt: string, hints: Record<string, unknown>) {
  const agent = (await new PrismaStore(prisma).listAgents()).find((a) => a.slug === slug);
  const system = agent ? agentSystemPrompt(agent) : `Você é ${slug === "rex" ? "Rex (Red Team)" : "Bia (Blue Team)"} do AgentHub. Responda em português do Brasil.`;
  const model = !agent?.model || agent.model.startsWith("mock") ? provider.defaultModel : agent.model;
  const res = await provider.complete({
    purpose,
    model: provider.isMock ? model : undefined,
    system,
    prompt,
    hints,
    maxTokens: 4000,
    signal: AbortSignal.timeout(Number(process.env.TASK_TIMEOUT_MS) || 60_000),
    agentSlug: slug,
    validate: purpose === "red_team" ? (t) => void parseRedTeam(t) : (t) => void parseTriage(t),
  });
  return res;
}

/**
 * Roda uma varredura completa (ferramentas → Rex → Bia → fechamento) e devolve o id.
 * repositoryId: testes do projeto; missionId: "Rodar agora" numa entrega.
 */
export async function runSecurityScan(p: { kind: ScanKind; trigger: string; repositoryId?: string | null; missionId?: string | null; scheduleId?: string | null; actor?: string }): Promise<string> {
  const sec = getSecurity();
  await ensureLlmSettings();
  let provider: LLMProvider | null = null;
  try {
    provider = serverProvider();
  } catch {
    provider = null;
  }
  const ws = p.missionId ? await prisma.missionWorkspace.findUnique({ where: { missionId: p.missionId }, include: { repository: true } }) : null;
  const repositoryId = ws?.repositoryId ?? p.repositoryId ?? null;
  if (!repositoryId) throw new Error("Informe o projeto ou a entrega.");
  const repo = ws?.repository ?? (await prisma.repository.findUniqueOrThrow({ where: { id: repositoryId } }));
  const key = ws ? `ws:${ws.id}` : `repo:${repositoryId}`;
  if (running.has(key)) throw new Error("Já há um teste de segurança rodando para este alvo. Aguarde terminar.");
  running.add(key);
  const ids = await agentIds();
  const simulate = !!(provider?.isMock || ws?.isSimulated || repo.isDemo);
  const scan = await sec.createScan({
    kind: p.kind,
    trigger: p.trigger,
    repositoryId,
    workspaceId: ws?.id ?? null,
    missionId: p.missionId ?? null,
    scheduleId: p.scheduleId ?? null,
    isSimulated: simulate,
  });
  await setStatus([ids.rex, ids.bia], "WORKING");
  await prisma.event.create({
    data: { missionId: p.missionId ?? null, agentId: ids.rex, type: "SECURITY_SCAN_STARTED", summary: `Rex e Bia começaram o teste de segurança ${labelKind(p.kind)} (${p.trigger}${p.actor ? `, por ${p.actor}` : ""}) em ${repo.name}.` },
  });
  let cost = 0;
  try {
    const material = await sec.runAutomated(scan.id);
    const deep = p.kind === "MONTHLY";
    // Rex: no portão manual da entrega, no exercício mensal e na checagem de release.
    if (provider && (deep || p.kind === "MANUAL" || p.kind === "RELEASE")) {
      await sec.queueRexRetest(scan.id);
      const seen = await prisma.securityFinding.findMany({ where: { lastSeenScanId: scan.id, tool: { not: "rex" } } });
      const retest = await prisma.securityFinding.findMany({ where: ws ? { workspaceId: ws.id, tool: "rex", status: "AWAITING_RETEST" } : { repositoryId, workspaceId: null, tool: "rex", status: "AWAITING_RETEST" } });
      let result: RedTeamResult | null = null;
      let note: string | undefined;
      try {
        const res = await ask(
          provider,
          "rex",
          "red_team",
          redTeamPrompt({
            missionTitle: ws ? `entrega da missão ${p.missionId}` : `projeto ${repo.name}`,
            objective: repo.description,
            patch: material.patch,
            files: material.files,
            toolReport: seen.map((f) => `- [${f.severity}] (${f.tool}) ${f.title} @ ${f.location}`).join("\n"),
            retest: retest.map((f) => ({ id: f.id, title: f.title, severity: f.severity, category: f.category, cwe: f.cwe, location: f.location, evidence: f.evidence, tool: f.tool, description: f.description })),
            target: material.targets[0] ?? null,
            deep,
          }),
          { patch: material.patch, retest: retest.map((f) => ({ id: f.id, title: f.title, location: f.location })), deep, files: material.files },
        );
        cost += res.costUsd;
        result = parseRedTeam(res.text);
      } catch (e) {
        note = (e as Error).message;
      }
      await sec.recordRedTeam({ scanId: scan.id, result, note, rexId: ids.rex });
    }
    // Bia: triagem de tudo que ainda não foi triado.
    const items = await sec.untriaged(scan.id);
    if (items.length && provider) {
      let result: TriageResult | null = null;
      let note: string | undefined;
      try {
        const res = await ask(provider, "bia", "triage", triagePrompt({ scope: repo.name, items, deep }), { items });
        cost += res.costUsd;
        result = parseTriage(res.text);
      } catch (e) {
        note = (e as Error).message;
      }
      await sec.applyTriage({ scanId: scan.id, result, note, biaId: ids.bia, owners: { kai: ids.kai, otto: ids.otto } });
    } else if (items.length) {
      await sec.applyTriage({ scanId: scan.id, result: null, note: "provedor de IA indisponível", biaId: ids.bia, owners: { kai: ids.kai, otto: ids.otto } });
    }
    await prisma.securityScan.update({ where: { id: scan.id }, data: { costUsd: cost } });
    const verdict = await sec.finishScan(scan.id);
    if (p.scheduleId) await sec.scheduleDone(p.scheduleId, scan.id, verdict.blocking.length ? "BLOCKED" : "PASSED");
    // Teste regular (sem missão) com crítico/alto confirmado: abre a correção e pede sua aprovação para começar.
    if (!ws && verdict.blocking.length) await openFixMission(repositoryId, scan.id).catch((e) => console.error("[seguranca] missão de correção:", e));
    await prisma.event.create({
      data: {
        missionId: p.missionId ?? null,
        agentId: ids.bia,
        type: verdict.blocking.length ? "SECURITY_SCAN_BLOCKED" : "SECURITY_SCAN_PASSED",
        summary: verdict.blocking.length
          ? `Teste de segurança ${labelKind(p.kind)} em ${repo.name}: ${verdict.blocking.length} achado(s) crítico/alto aberto(s).`
          : `Teste de segurança ${labelKind(p.kind)} em ${repo.name} sem achado crítico/alto aberto.`,
      },
    });
    // Entrega aguardando aprovação que ficou liberada: refaz os artefatos retidos.
    if (ws && !verdict.blocking.length && ws.status === "AWAITING_APPROVAL") {
      const m = await prisma.mission.findUnique({ where: { id: ws.missionId } });
      if (m) await getCodeDelivery().generateArtifacts(ws.missionId, m.title).catch(() => undefined);
    }
    return scan.id;
  } catch (e) {
    await sec.failScan(scan.id, (e as Error).message);
    if (p.scheduleId) await sec.scheduleDone(p.scheduleId, scan.id, "ERROR");
    return scan.id;
  } finally {
    running.delete(key);
    await setStatus([ids.rex, ids.bia], "ONLINE");
  }
}

function labelKind(k: ScanKind) {
  return { GATE: "do portão", MANUAL: "manual", DAILY: "diário", WEEKLY: "semanal", MONTHLY: "mensal (Red Team)", RELEASE: "de release" }[k];
}

/**
 * Achado crítico/alto em teste regular: cria a missão de correção (com a tarefa
 * já atribuída ao Kai/Otto) parada, esperando sua aprovação para começar.
 */
async function openFixMission(repositoryId: string, scanId: string) {
  const findings = await prisma.securityFinding.findMany({ where: { repositoryId, workspaceId: null, fixTaskId: null } });
  const blocking = findings.filter((f) => isBlocking(f));
  if (!blocking.length) return;
  const repo = await prisma.repository.findUniqueOrThrow({ where: { id: repositoryId } });
  const ids = await agentIds();
  const store = new PrismaStore(prisma);
  const provider = serverProvider();
  const infra = blocking.every((f) => f.assigneeAgentId && f.assigneeAgentId === ids.otto);
  const owner = (infra ? ids.otto : ids.kai) ?? ids.atlas;
  if (!owner) return;
  const list = blocking.map((f) => `- [segurança] [${SEVERITY_LABEL[f.severity]}] ${f.title} — ${f.location}\n  Recomendação da Bia: ${f.recommendation}`).join("\n");
  const mission = await store.createMission({
    title: `Segurança: corrigir ${blocking.length} achado(s) em ${repo.name}`,
    objective: `Corrigir os achados crítico/alto do teste regular de segurança e passar no reteste do Rex:\n${list}`,
    context: `Aberta automaticamente pela Bia a partir da varredura ${scanId}.`,
    deadline: null,
    autonomy: "SUPERVISED",
    costLimitUsd: Number(process.env.DEFAULT_COST_LIMIT_USD) || 1,
    tokenLimit: 200_000,
    maxIterations: 20,
    provider: provider.id,
  });
  const [task] = await store.createTasks(mission.id, [
    {
      key: "F1",
      title: "Ajustes: correção de segurança",
      description: `Correções pedidas pela Bia (Blue Team):\n${list}`,
      acceptanceCriteria: "Achados corrigidos, teste de regressão de segurança criado e reteste do Rex aprovado.",
      order: 0,
      priority: 1,
      assigneeId: owner,
      reviewerId: null,
      toolSlug: null,
      maxAttempts: 3,
      timeoutMs: Number(process.env.TASK_TIMEOUT_MS) || 60_000,
      dependsOnKeys: [],
    },
  ]);
  await store.updateTask(task.id, { reviewNotes: `Correções pedidas pela Bia (Blue Team):\n${list}` });
  const reviewer = await prisma.agent.findFirst({ where: { isReviewer: true } });
  if (reviewer) await prisma.task.update({ where: { id: task.id }, data: { reviewerId: reviewer.id } });
  await store.createApproval({
    missionId: mission.id,
    requestedById: ids.bia,
    kind: "SECURITY_FIX",
    title: `Começar a correção de segurança em ${repo.name}?`,
    reason: `O teste regular encontrou ${blocking.length} achado(s) crítico/alto. Aprovar cria a branch da missão e coloca ${infra ? "o Otto" : "o Kai"} para corrigir; depois a Vera revisa e o Rex refaz o ataque. Recusar mantém os achados abertos no painel de Segurança.`,
    payload: { repositoryId, findingIds: blocking.map((f) => f.id), scanId },
  });
  await store.updateMission(mission.id, { status: "AWAITING_APPROVAL" });
  await prisma.securityFinding.updateMany({ where: { id: { in: blocking.map((f) => f.id) } }, data: { fixTaskId: task.id } });
  await store.addEvent({ missionId: mission.id, agentId: ids.bia, type: "SECURITY_FIX_PROPOSED", summary: `Bia abriu a missão de correção de ${blocking.length} achado(s) de segurança e pediu sua aprovação para começar.` });
}

// ------------------------------------------------------------------ agendador
const sched = globalThis as unknown as { __agenthubSecurityScheduler?: NodeJS.Timeout };

/** Laço do agendador (1 por processo). Fuso America/Sao_Paulo; trava por agenda no banco. */
export function startSecurityScheduler() {
  if (sched.__agenthubSecurityScheduler) return;
  const everyMs = Math.max(15_000, Number(process.env.SECURITY_SCHEDULER_INTERVAL_MS) || 60_000);
  const tick = async () => {
    try {
      const sec = getSecurity();
      await sec.expireRiskAcceptances();
      for (const r of await prisma.repository.findMany({ select: { id: true } })) await sec.ensureSchedules(r.id);
      for (const s of await sec.claimDue()) {
        const kind = s.frequency as ScanKind;
        await runSecurityScan({ kind, trigger: "agendado", repositoryId: s.repositoryId, scheduleId: s.id }).catch(async (e) => {
          console.error("[seguranca] agenda falhou:", e);
          await sec.scheduleDone(s.id, null, "ERROR").catch(() => undefined);
        });
      }
    } catch (e) {
      console.error("[seguranca] agendador:", (e as Error).message);
    }
  };
  sched.__agenthubSecurityScheduler = setInterval(() => void tick(), everyMs);
  sched.__agenthubSecurityScheduler.unref?.();
  setTimeout(() => void tick(), 5_000).unref?.();
  console.log(`[seguranca] agendador ligado (a cada ${Math.round(everyMs / 1000)} s, fuso America/Sao_Paulo).`);
}
