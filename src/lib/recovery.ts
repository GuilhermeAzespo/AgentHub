// Reconciliação de missões/tarefas e watchdog de travamento. SOMENTE NO SERVIDOR.
//
// A execução de uma missão vive na memória do processo. Se o servidor reinicia
// (deploy, queda) ou um worker para de dar sinal, o banco ficaria dizendo
// "executando" para sempre. Aqui isso vira um estado real e visível:
//  - missão sem heartbeat → pausada, com o motivo e a última etapa; as tarefas
//    que estavam "Fazendo" voltam para "A fazer" (sem perder tentativa);
//  - missão encerrada com tarefa aberta → tarefa encerrada, com o motivo;
//  - aprovação pendente de missão encerrada → fechada, com o motivo;
//  - "aguardando aprovação" sem nenhuma aprovação pendente → pausada, pronta para retomar.
// Nada é apagado: tudo fica registrado em eventos.
import type { PrismaClient } from "@prisma/client";
import { OPEN_TASK_STATUSES, stallMs } from "@/domain/lifecycle";
import { RUNNER_ID, runnerHost } from "@/cluster/identity";
import { withLease } from "@/cluster/lease";
import { workerConfig } from "@/cluster/queue";

export interface ReconcileReport {
  stalled: number;
  /** missões de um worker que caiu postas de volta na fila para outro host pegar */
  takenOver: number;
  tasksRequeued: number;
  tasksClosed: number;
  approvalsClosed: number;
  inconsistent: number;
  orphanPaused: number;
}

const fmt = (d: Date | null) => (d ? d.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }) : "desconhecido");

/** Hora do banco (UTC): todos os hosts comparam sinais de vida no mesmo relógio. */
export async function dbNow(db: Pick<PrismaClient, "$queryRaw">): Promise<Date> {
  try {
    const rows = await db.$queryRaw<{ now: Date }[]>`SELECT (now() AT TIME ZONE 'UTC') AS "now"`;
    const d = rows[0]?.now;
    return d instanceof Date && Number.isFinite(d.getTime()) ? d : new Date();
  } catch {
    return new Date();
  }
}

export async function reconcileMissions(
  db: PrismaClient,
  opts: {
    reason: "boot" | "watchdog";
    isLocal: (missionId: string) => boolean;
    now?: Date;
    staleMs?: number;
    /** retomadas automáticas em outro worker por missão (0 = sempre pausa e pede você) */
    maxRecoveries?: number;
  },
): Promise<ReconcileReport> {
  const now = opts.now ?? (await dbNow(db));
  const maxRecoveries = Math.max(0, opts.maxRecoveries ?? 0);
  // No boot, 45 s bastam: o heartbeat é um timer a cada 15 s, independente da IA;
  // 3 sinais perdidos = worker morto (uma réplica viva continua dando sinal).
  const staleMs = opts.staleMs ?? (opts.reason === "boot" ? Math.min(45_000, stallMs()) : stallMs());
  const cutoff = new Date(now.getTime() - staleMs);
  const r: ReconcileReport = { stalled: 0, takenOver: 0, tasksRequeued: 0, tasksClosed: 0, approvalsClosed: 0, inconsistent: 0, orphanPaused: 0 };

  // 1) "Executando" sem worker vivo.
  const active = await db.mission.findMany({ where: { status: { in: ["PLANNING", "RUNNING"] } } });
  for (const m of active) {
    if (opts.isLocal(m.id)) continue;
    const beat = m.heartbeatAt ?? m.updatedAt;
    if (beat > cutoff) continue;
    const host = runnerHost(m.runnerId);
    const on = host ? ` em ${host}` : "";
    const why =
      opts.reason === "boot"
        ? `Interrompida: o servidor reiniciou durante a execução${on} (último sinal ${fmt(beat)}${m.stage ? `, etapa: ${m.stage}` : ""}).`
        : `Travada: nenhum sinal do worker${on} desde ${fmt(beat)}${m.stage ? ` (etapa: ${m.stage})` : ""}.`;
    // Divisão entre hosts: dentro do limite, volta para a fila e outro worker
    // vivo (ou este, depois do reinício) continua de onde parou, sem esperar você.
    const auto = m.recoveries < maxRecoveries;
    const waitReason = auto
      ? `${why} Retomando automaticamente em outro worker (retomada ${m.recoveries + 1} de ${maxRecoveries}).`
      : `${why}${maxRecoveries > 0 ? ` As ${maxRecoveries} retomada(s) automática(s) já foram usadas.` : ""} Retome para continuar de onde parou, ou cancele.`;
    // Compare-and-set: só mexe se ninguém mudou o status nem assumiu nesse meio-tempo.
    const ok = await db.mission.updateMany({
      where: { id: m.id, status: m.status, OR: [{ heartbeatAt: null }, { heartbeatAt: { lte: cutoff } }] },
      data: {
        status: "PAUSED",
        waitReason: waitReason.slice(0, 500),
        lastError: why.slice(0, 1000),
        runnerId: null,
        ...(auto ? { queuedAt: now, recoveries: { increment: 1 } } : { queuedAt: null }),
      },
    });
    if (!ok.count) continue;
    if (auto) r.takenOver++;
    else r.stalled++;
    const tasks = await db.task.findMany({ where: { missionId: m.id, status: { in: ["IN_PROGRESS", "IN_REVIEW"] } } });
    for (const t of tasks) {
      await db.task.update({ where: { id: t.id }, data: { status: "TODO", attempts: Math.max(0, t.attempts - 1), claimedBy: null } });
      r.tasksRequeued++;
    }
    await db.event.create({
      data: {
        missionId: m.id,
        type: auto ? "MISSION_TAKEOVER" : opts.reason === "boot" ? "MISSION_RECOVERED" : "MISSION_STALLED",
        summary: auto
          ? `${why} Voltou para a fila: o próximo worker livre continua de onde parou (${tasks.length} tarefa(s) voltaram para "A fazer").`
          : `${why} ${tasks.length} tarefa(s) voltaram para "A fazer".`,
        data: { reason: opts.reason, lastBeat: beat.toISOString(), stage: m.stage, tasks: tasks.map((t) => t.key), previousHost: host, auto, recovery: auto ? m.recoveries + 1 : null },
      },
    });
  }

  // 2) Missão encerrada com tarefa aberta.
  const ended = await db.mission.findMany({ where: { status: { in: ["COMPLETED", "FAILED", "CANCELLED"] }, tasks: { some: { status: { in: OPEN_TASK_STATUSES } } } }, select: { id: true, status: true } });
  for (const m of ended) {
    const label = { COMPLETED: "concluída", FAILED: "encerrada com falha", CANCELLED: "cancelada" }[m.status as "COMPLETED" | "FAILED" | "CANCELLED"];
    const open = await db.task.findMany({ where: { missionId: m.id, status: { in: OPEN_TASK_STATUSES } } });
    for (const t of open) {
      await db.task.update({ where: { id: t.id }, data: { status: "CANCELLED", claimedBy: null, reviewNotes: [t.reviewNotes, `Encerrada na reconciliação: a missão já estava ${label}.`].filter(Boolean).join("\n").slice(-4000) } });
      r.tasksClosed++;
    }
    await db.event.create({ data: { missionId: m.id, type: "TASKS_RECONCILED", summary: `${open.length} tarefa(s) aberta(s) encerrada(s): a missão já estava ${label}.`, data: { tasks: open.map((t) => t.key) } } });
  }

  // 3) Aprovação pendente de missão encerrada.
  const stale = await db.approval.findMany({ where: { status: "PENDING", mission: { status: { in: ["COMPLETED", "FAILED", "CANCELLED"] } } }, select: { id: true, missionId: true, title: true } });
  for (const a of stale) {
    await db.approval.update({ where: { id: a.id }, data: { status: "REJECTED", decidedAt: now, decisionNote: "Fechada automaticamente: a missão já estava encerrada." } });
    await db.event.create({ data: { missionId: a.missionId, type: "APPROVAL_RECONCILED", summary: `Aprovação "${a.title}" fechada: a missão já estava encerrada.` } });
    r.approvalsClosed++;
  }

  // 4) "Aguardando aprovação" sem nenhuma pendente.
  const waiting = await db.mission.findMany({ where: { status: "AWAITING_APPROVAL", approvals: { none: { status: "PENDING" } } }, select: { id: true, updatedAt: true } });
  for (const m of waiting) {
    if (opts.isLocal(m.id) || m.updatedAt > cutoff) continue;
    const ok = await db.mission.updateMany({ where: { id: m.id, status: "AWAITING_APPROVAL" }, data: { status: "PAUSED", waitReason: "Parada sem nenhuma decisão pendente (estado corrigido na reconciliação). Retome ou cancele." } });
    if (!ok.count) continue;
    await db.event.create({ data: { missionId: m.id, type: "MISSION_RECONCILED", summary: "Missão marcada como aguardando aprovação sem nenhuma aprovação pendente: ficou pausada, pronta para retomar." } });
    r.inconsistent++;
  }

  // 5) Pausada sem motivo e sem ninguém para retomar.
  // (na fila = algum worker vai pegar; não é órfã)
  const paused = await db.mission.findMany({ where: { status: "PAUSED", waitReason: null, resumeAt: null, queuedAt: null, updatedAt: { lte: cutoff } }, select: { id: true } });
  for (const m of paused) {
    if (opts.isLocal(m.id)) continue;
    await db.mission.updateMany({ where: { id: m.id, status: "PAUSED", waitReason: null }, data: { waitReason: "Pronta para retomar: nenhum worker pegou a missão depois da última decisão." } });
    r.orphanPaused++;
  }

  return r;
}

const g = globalThis as unknown as { __agenthubWatchdog?: NodeJS.Timeout };

/**
 * Reconcilia no boot e depois a cada minuto. Com vários hosts, só quem segura a
 * trava "missions:reconcile" roda a volta (as outras esperam a próxima); se esse
 * host cair, a trava vence e outro assume.
 */
export function startMissionWatchdog() {
  if (g.__agenthubWatchdog) return;
  const everyMs = Math.max(15_000, Number(process.env.MISSION_WATCHDOG_INTERVAL_MS) || 60_000);
  const run = async (reason: "boot" | "watchdog") => {
    try {
      const [{ prisma }, { isMissionRunning }] = await Promise.all([import("@/persistence/db"), import("@/orchestrator/engine")]);
      const rep = await withLease(prisma, "missions:reconcile", RUNNER_ID, everyMs + 15_000, () =>
        reconcileMissions(prisma, { reason, isLocal: isMissionRunning, maxRecoveries: workerConfig().maxRecoveries }),
      );
      if (!rep) return; // outro host está reconciliando
      const total = Object.values(rep).reduce((a, b) => a + b, 0);
      if (total) console.log(`[missoes] reconciliação (${reason}): ${JSON.stringify(rep)}`);
    } catch (e) {
      console.error(`[missoes] reconciliação (${reason}) falhou:`, (e as Error).message);
    }
  };
  void run("boot");
  // Se o último sinal do processo anterior ainda era recente no boot, a segunda
  // passada (50 s depois) já o pega, sem esperar o limite do watchdog.
  setTimeout(() => void run("boot"), 50_000).unref?.();
  g.__agenthubWatchdog = setInterval(() => void run("watchdog"), everyMs);
  g.__agenthubWatchdog.unref?.();
}
