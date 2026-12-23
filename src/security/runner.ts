// Execuções de segurança fora do fluxo da missão: "Rodar agora" (por projeto ou
// por entrega), testes regulares agendados e checagem de release. O Rex e a Bia
// entram pela IA (MockProvider no modo simulação); o resto é ferramenta.
// SOMENTE NO SERVIDOR.
import { prisma } from "@/persistence/db";
import { RUNNER_ID } from "@/cluster/identity";
import { acquireLease } from "@/cluster/lease";
import { DEFAULT_MAX_ITERATIONS } from "@/domain/types";
import { PrismaStore } from "@/persistence/prisma-store";
import type { LLMProvider } from "@/providers/types";
import { getCodeDelivery, getSecurityService, serverProvider } from "@/lib/runtime";
import { ensureLlmSettings } from "@/lib/llm-server";
import { agentSystemPrompt } from "@/orchestrator/prompts";
import { parseRedTeam, parseTriage, redTeamPrompt, triagePrompt, type RedTeamResult, type TriageResult } from "./ai";
import { PrismaSecurity } from "./service";
import { authorizationState, phasePlan, profileForKind, PROFILE_LABEL, type ScanProfile } from "./target";
import { isBlocking, SEVERITY_LABEL, type ScanKind } from "./types";

const g = globalThis as unknown as { __agenthubSecurityRuns?: Set<string>; __agenthubSecurityAborts?: Map<string, AbortController> };
const running = (g.__agenthubSecurityRuns ??= new Set<string>());
const aborts = (g.__agenthubSecurityAborts ??= new Map<string, AbortController>());

export function getSecurity(): PrismaSecurity {
  return getSecurityService();
}

export function isScanRunning(key: string) {
  return running.has(key);
}

/** Modo simulação (perfil Simulação/sem chave): alvo de exemplo e resultados simulados. */
export async function simulationMode(): Promise<boolean> {
  await ensureLlmSettings();
  try {
    return serverProvider().isMock;
  } catch {
    return true;
  }
}

/** Botão "Parar execução": marca no banco (vale para outras réplicas) e corta as requisições em andamento aqui. */
export async function stopSecurityScan(scanId: string, by: string) {
  await getSecurity().requestStop(scanId, by);
  aborts.get(scanId)?.abort();
}

/** Valida o alvo de uma execução dinâmica: mesmo projeto, ativo e com autorização válida. */
export async function assertTargetUsable(targetId: string, repositoryId: string, profile: ScanProfile) {
  const t = await prisma.securityTarget.findUnique({ where: { id: targetId } });
  if (!t || t.repositoryId !== repositoryId) throw new Error("Alvo não encontrado neste projeto.");
  if (profile === "code") return t;
  if (t.archivedAt || !t.enabled) throw new Error("Este alvo está desativado.");
  const a = authorizationState(t);
  if (!a.valid) throw new Error(`Nenhum teste dinâmico roda sem autorização válida: ${a.label}. Registre a autorização em Segurança → Alvos, ou escolha "Somente código".`);
  if (t.environment === "INTERNAL" && !t.internalConfirmedBy) throw new Error("Alvo interno: falta a confirmação de um administrador.");
  return t;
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
export async function runSecurityScan(p: {
  kind: ScanKind;
  trigger: string;
  repositoryId?: string | null;
  missionId?: string | null;
  scheduleId?: string | null;
  actor?: string;
  /** alvo dinâmico (obrigatório para perfis com teste dinâmico) */
  targetId?: string | null;
  profile?: ScanProfile;
  /** chamado assim que a execução é criada (a tela abre o progresso) */
  onCreated?: (scanId: string) => void;
}): Promise<string> {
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
  const profile: ScanProfile = p.profile ?? profileForKind(p.kind);
  // Entrega "Rodar agora": usa o alvo autorizado do projeto, se houver.
  const targetId = p.targetId ?? (ws && profile !== "code" ? ((await sec.targets.defaultTarget(repositoryId))?.id ?? null) : null);
  const target = targetId ? await assertTargetUsable(targetId, repositoryId, profile) : null;
  const key = ws ? `ws:${ws.id}` : `repo:${repositoryId}`;
  if (running.has(key)) throw new Error("Já há um teste de segurança rodando neste projeto. Aguarde terminar ou pare a execução atual.");
  running.add(key);
  const ids = await agentIds();
  const simulate = !!(provider?.isMock || ws?.isSimulated || repo.isDemo || target?.isDemo);
  const phases = phasePlan(p.kind, profile, target && profile !== "code" ? target : null);
  let scan: Awaited<ReturnType<PrismaSecurity["createScan"]>>;
  try {
    scan = await sec.createScan({
      kind: p.kind,
      trigger: p.trigger,
      repositoryId,
      workspaceId: ws?.id ?? null,
      missionId: p.missionId ?? null,
      scheduleId: p.scheduleId ?? null,
      isSimulated: simulate,
      targetId: target?.id ?? null,
      profile,
      phases,
      requestedBy: p.actor ?? (p.scheduleId ? "agenda" : null),
    });
  } catch (e) {
    running.delete(key);
    throw e;
  }
  const ctrl = new AbortController();
  aborts.set(scan.id, ctrl);
  p.onCreated?.(scan.id);
  if (target) {
    await prisma.securityTargetAudit.create({ data: { targetId: target.id, action: "scan_started", by: p.actor ?? (p.scheduleId ? "agenda" : "AgentHub"), detail: { scanId: scan.id, kind: p.kind, profile } } });
  }
  await setStatus([ids.rex, ids.bia], "WORKING");
  await prisma.event.create({
    data: {
      missionId: p.missionId ?? null,
      agentId: ids.rex,
      type: "SECURITY_SCAN_STARTED",
      summary: `Rex e Bia começaram o teste de segurança ${labelKind(p.kind)} (${PROFILE_LABEL[profile].toLowerCase()}, ${p.trigger}${p.actor ? `, por ${p.actor}` : ""}) em ${repo.name}${target && profile !== "code" ? `, alvo ${target.value || target.url}` : ", só código"}.`,
    },
  });
  // Parada: botão (local) ou pedido gravado no banco (outra réplica). Consulta o banco no máximo a cada 2 s.
  let lastPoll = 0;
  let stopFlag = false;
  const shouldStop = async () => {
    if (ctrl.signal.aborted || stopFlag) return true;
    if (Date.now() - lastPoll > 2000) {
      lastPoll = Date.now();
      stopFlag = await sec.isStopRequested(scan.id);
    }
    return stopFlag;
  };
  let cost = 0;
  try {
    const material = await sec.runAutomated(scan.id, { shouldStop, signal: ctrl.signal });
    await sec.rememberFiles(scan.id, material.files);
    let stopped = material.stopped ?? ((await shouldStop()) ? "execução interrompida pelo usuário" : null);
    const deep = p.kind === "MONTHLY";
    const plannedRex = phases.includes("red_team");
    // Rex: checagem completa/manual, exercício mensal e checagem de release.
    if (plannedRex && stopped) await sec.setPhase(scan.id, "red_team", "stopped", stopped);
    else if (plannedRex && !provider) {
      await sec.setPhase(scan.id, "red_team", "skipped", "provedor de IA indisponível");
      await sec.noteAiFailure(scan.id, new Error("nenhum provedor de IA disponível"));
    }
    if (provider && plannedRex && !stopped) {
      await sec.setPhase(scan.id, "red_team", "running");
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
        await sec.noteAiFailure(scan.id, e);
      }
      await sec.recordRedTeam({ scanId: scan.id, result, note, rexId: ids.rex });
      await sec.setPhase(scan.id, "red_team", result ? "done" : "error", result ? `${result.findings.length} achado(s) novo(s), ${result.retest.length} retestado(s)` : (note ?? "não concluiu"));
    }
    stopped = stopped ?? ((await shouldStop()) ? "execução interrompida pelo usuário" : null);
    // Bia: triagem de tudo que ainda não foi triado (inclusive numa execução interrompida, para não deixar achado sem dono).
    const items = await sec.untriaged(scan.id);
    await sec.setPhase(scan.id, "triage", "running", items.length ? `${items.length} achado(s) para triar` : "nada novo para triar");
    if (items.length && provider) {
      let result: TriageResult | null = null;
      let note: string | undefined;
      try {
        const res = await ask(provider, "bia", "triage", triagePrompt({ scope: repo.name, items, deep }), { items });
        cost += res.costUsd;
        result = parseTriage(res.text);
      } catch (e) {
        note = (e as Error).message;
        await sec.noteAiFailure(scan.id, e);
      }
      await sec.applyTriage({ scanId: scan.id, result, note, biaId: ids.bia, owners: { kai: ids.kai, otto: ids.otto } });
      await sec.setPhase(scan.id, "triage", result ? "done" : "error", result ? `${result.decisions.length} decisão(ões) da Bia` : (note ?? "não concluiu"));
    } else if (items.length) {
      await sec.noteAiFailure(scan.id, new Error("nenhum provedor de IA disponível"));
      await sec.applyTriage({ scanId: scan.id, result: null, note: "provedor de IA indisponível", biaId: ids.bia, owners: { kai: ids.kai, otto: ids.otto } });
      await sec.setPhase(scan.id, "triage", "error", "provedor de IA indisponível: triagem determinística aplicada; a Bia fica pendente");
    } else {
      await sec.setPhase(scan.id, "triage", "done", "nada novo para triar");
    }
    await prisma.securityScan.update({ where: { id: scan.id }, data: { costUsd: cost } });
    if (stopped) await sec.closePendingPhases(scan.id, "stopped", stopped);
    const verdict = await sec.finishScan(scan.id, { stopped });
    if (p.scheduleId) await sec.scheduleDone(p.scheduleId, scan.id, stopped ? "STOPPED" : verdict.blocking.length ? "BLOCKED" : "PASSED");
    // Teste regular (sem missão) com crítico/alto confirmado: abre a correção e pede sua aprovação para começar.
    if (!ws && !stopped && verdict.blocking.length) await openFixMission(repositoryId, scan.id).catch((e) => console.error("[seguranca] missão de correção:", e));
    await prisma.event.create({
      data: {
        missionId: p.missionId ?? null,
        agentId: ids.bia,
        type: stopped ? "SECURITY_SCAN_STOPPED" : verdict.blocking.length ? "SECURITY_SCAN_BLOCKED" : "SECURITY_SCAN_PASSED",
        summary: stopped
          ? `Teste de segurança ${labelKind(p.kind)} em ${repo.name} interrompido (${stopped}).`
          : verdict.blocking.length
            ? `Teste de segurança ${labelKind(p.kind)} em ${repo.name}: ${verdict.blocking.length} achado(s) crítico/alto aberto(s).`
            : verdict.aiPending
              ? `Teste de segurança ${labelKind(p.kind)} em ${repo.name} concluído com ressalvas: sem crítico/alto nas ferramentas, mas a análise de IA (Rex/Bia) está pendente.`
              : `Teste de segurança ${labelKind(p.kind)} em ${repo.name} sem achado crítico/alto aberto.`,
      },
    });
    // Entrega aguardando aprovação que ficou liberada: refaz os artefatos retidos.
    if (ws && !stopped && !verdict.blocking.length && !verdict.aiPending && ws.status === "AWAITING_APPROVAL") {
      const m = await prisma.mission.findUnique({ where: { id: ws.missionId } });
      if (m) await getCodeDelivery().generateArtifacts(ws.missionId, m.title).catch(() => undefined);
    }
    await makeReport(sec, scan.id);
    return scan.id;
  } catch (e) {
    await sec.closePendingPhases(scan.id, "error", (e as Error).message.slice(0, 200)).catch(() => undefined);
    await sec.failScan(scan.id, (e as Error).message);
    if (p.scheduleId) await sec.scheduleDone(p.scheduleId, scan.id, "ERROR");
    await makeReport(sec, scan.id);
    return scan.id;
  } finally {
    running.delete(key);
    aborts.delete(scan.id);
    await setStatus([ids.rex, ids.bia], "ONLINE");
  }
}

/** Fase final: PDF gerado automaticamente com os dados reais da execução. */
async function makeReport(sec: PrismaSecurity, scanId: string) {
  await sec.setPhase(scanId, "report", "running").catch(() => undefined);
  try {
    const r = await sec.generateReport(scanId, "AgentHub (automático)");
    await sec.setPhase(scanId, "report", "done", `${r.fileName} · ${Math.round(r.sizeBytes / 1024)} KB`);
  } catch (e) {
    console.error("[seguranca] PDF:", (e as Error).message);
    await sec.setPhase(scanId, "report", "error", `PDF não gerado: ${(e as Error).message}`.slice(0, 300)).catch(() => undefined);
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
    maxIterations: DEFAULT_MAX_ITERATIONS,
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
    // Vários hosts: só quem segura a trava roda a volta (cada agenda também tem a sua trava).
    const held = await acquireLease(prisma, "security:scheduler", RUNNER_ID, everyMs + 15_000).catch(() => false);
    if (!held) return;
    try {
      const sec = getSecurity();
      await sec.expireRiskAcceptances();
      for (const r of await prisma.repository.findMany({ select: { id: true } })) await sec.ensureSchedules(r.id);
      for (const s of await sec.claimDue()) {
        const kind = s.frequency as ScanKind;
        const profile = profileForKind(kind);
        // Rotina com teste dinâmico: precisa de alvo ativo e autorização válida. Senão, PAUSA e avisa (não testa).
        if (profile !== "code") {
          const t = s.targetId ? await prisma.securityTarget.findUnique({ where: { id: s.targetId } }) : null;
          const a = t ? authorizationState(t) : null;
          const why = !t
            ? "nenhum alvo selecionado para esta rotina"
            : t.archivedAt || !t.enabled
              ? `o alvo ${t.value || t.url} está desativado`
              : !a!.valid
                ? `${a!.label} para ${t.value || t.url}`
                : t.environment === "INTERNAL" && !t.internalConfirmedBy
                  ? `o alvo interno ${t.value || t.url} não foi confirmado por um administrador`
                  : null;
          if (why) {
            await sec.pauseSchedule(s.id, why).catch((e) => console.error("[seguranca] pausar agenda:", e));
            continue;
          }
        }
        if (s.pausedReason) await prisma.securitySchedule.update({ where: { id: s.id }, data: { pausedReason: null } });
        await runSecurityScan({ kind, trigger: "agendado", repositoryId: s.repositoryId, scheduleId: s.id, targetId: s.targetId, profile }).catch(async (e) => {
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
