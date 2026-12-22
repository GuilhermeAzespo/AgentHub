// Snapshot do escritório virtual: lê agentes, tarefas, missões, aprovações,
// execuções e eventos REAIS do banco e deriva o estado visual (src/office/state.ts).
import { prisma } from "@/persistence/db";
import { providerInfo } from "@/lib/runtime";
import { ensureLlmSettings } from "@/lib/llm-server";
import { PROVIDERS } from "@/providers/catalog";
import { currentLlmConfig, resolveProfile } from "@/providers/settings";
import { deriveOffice, RECENT_MS, type AgentVisual, type Flow } from "@/office/state";
import { todayISO } from "@/components/form/date-utils";

export interface OfficeAgentDTO {
  id: string;
  slug: string;
  name: string;
  role: string;
  specialty: string;
  description: string;
  model: string;
  autonomy: string;
  status: string;
  isOrchestrator: boolean;
  isReviewer: boolean;
  color: string;
  department: { slug: string; name: string; color: string };
  tools: { slug: string; name: string; sensitive: boolean }[];
  costUsd: number;
  runs: number;
  recent: { id: string; type: string; summary: string; at: string }[];
  messages: { id: string; kind: string; content: string; at: string; to: string | null }[];
}

export interface OfficeSnapshot {
  generatedAt: string;
  isMock: boolean;
  provider: string;
  /** selo do estado real: "SIMULAÇÃO", "GRATUITO · Gemini/Groq"... */
  providerLabel: string;
  summary: { working: number; activeMissions: number; pendingApprovals: number; costTodayUsd: number };
  agents: OfficeAgentDTO[];
  visuals: Record<string, AgentVisual>;
  flows: Flow[];
  missions: { id: string; title: string; status: string; progress: number }[];
  /** entregas de código em revisão (Vera) ou aguardando o usuário: indicador nas salas do Atlas e da Vera */
  deliveries: { inReview: number; awaitingApproval: number };
}

const ACTIVE = ["PLANNING", "RUNNING", "AWAITING_APPROVAL", "PAUSED"] as const;

/** Modelo principal do agente no roteamento atual (ex.: "Gemini · gemini-3.8-flash"). */
export function routeLabel(slug: string): string {
  const cfg = currentLlmConfig();
  const paid = resolveProfile(cfg).profile === "paid" ? cfg.paidRouting[slug] : undefined;
  if (paid) return `${PROVIDERS[paid.provider].name} · ${paid.model}`;
  const first = (cfg.routing[slug] ?? cfg.routing.default ?? [])[0];
  return first ? `${PROVIDERS[first.provider].name.replace("Google ", "")} · ${cfg.models[first.provider][first.tier]}` : "—";
}

/** Início do dia de hoje no fuso da aplicação, em UTC. */
export function startOfTodayUTC(tz = process.env.APP_TIMEZONE || "America/Sao_Paulo", now = new Date()): Date {
  const iso = todayISO(tz, now);
  const noon = new Date(`${iso}T12:00:00Z`);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(noon);
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const asUTC = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
  const offset = asUTC - noon.getTime();
  return new Date(Date.parse(`${iso}T00:00:00Z`) - offset);
}

export async function getOfficeSnapshot(): Promise<OfficeSnapshot> {
  const now = new Date();
  const recentCut = new Date(now.getTime() - Math.max(RECENT_MS, 60_000));
  await ensureLlmSettings();
  const provider = providerInfo();

  const [agents, missions, tasks, approvals, costByAgent, costToday, events, messages, deliveryGroups] = await Promise.all([
    prisma.agent.findMany({
      orderBy: { order: "asc" },
      include: { department: true, permissions: { include: { tool: true } } },
    }),
    prisma.mission.findMany({
      where: { OR: [{ status: { in: [...ACTIVE] } }, { completedAt: { gte: recentCut } }] },
      orderBy: { createdAt: "desc" },
      select: { id: true, title: true, status: true, completedAt: true, tasks: { select: { status: true } } },
    }),
    prisma.task.findMany({
      where: { OR: [{ mission: { status: { in: [...ACTIVE] } } }, { completedAt: { gte: recentCut } }] },
      select: {
        id: true,
        key: true,
        title: true,
        status: true,
        missionId: true,
        assigneeId: true,
        reviewerId: true,
        toolSlug: true,
        attempts: true,
        reviewNotes: true,
        completedAt: true,
      },
    }),
    prisma.approval.findMany({
      where: { status: "PENDING" },
      select: { id: true, kind: true, title: true, missionId: true, taskId: true, requestedById: true },
    }),
    prisma.run.groupBy({ by: ["agentId"], _sum: { costUsd: true }, _count: { _all: true } }),
    // Fora da simulação, o custo do dia é só o uso real (US$ 0,00 enquanto for gratuito).
    prisma.run.aggregate({ where: { startedAt: { gte: startOfTodayUTC() }, ...(provider.isMock ? {} : { isMock: false }) }, _sum: { costUsd: true } }),
    prisma.event.findMany({ where: { agentId: { not: null } }, orderBy: { createdAt: "desc" }, take: 120 }),
    prisma.message.findMany({
      where: { fromAgentId: { not: null } },
      orderBy: { createdAt: "desc" },
      take: 80,
      include: { toAgent: { select: { name: true } } },
    }),
    prisma.missionWorkspace
      .groupBy({ by: ["status"], where: { status: { in: ["IN_REVIEW", "AWAITING_APPROVAL"] } }, _count: { _all: true } })
      .catch(() => [] as { status: string; _count: { _all: number } }[]),
  ]);

  const derived = deriveOffice({
    agents: agents.map((a) => ({
      id: a.id,
      slug: a.slug,
      name: a.name,
      status: a.status,
      isOrchestrator: a.isOrchestrator,
      isReviewer: a.isReviewer,
      departmentSlug: a.department.slug,
    })),
    tasks,
    missions: missions.map((m) => ({
      id: m.id,
      title: m.title,
      status: m.status,
      completedAt: m.completedAt,
      totalTasks: m.tasks.length,
      doneTasks: m.tasks.filter((t) => t.status === "DONE" || t.status === "CANCELLED").length,
    })),
    approvals,
    now,
  });

  const cost = new Map(costByAgent.map((c) => [c.agentId, { usd: c._sum.costUsd ?? 0, runs: c._count._all }]));

  return {
    generatedAt: now.toISOString(),
    isMock: provider.isMock,
    provider: provider.id,
    providerLabel: provider.label,
    summary: {
      working: Object.values(derived.agents).filter((v) => v.visual === "working" || v.visual === "reviewing").length,
      activeMissions: missions.filter((m) => (ACTIVE as readonly string[]).includes(m.status)).length,
      pendingApprovals: approvals.length,
      costTodayUsd: costToday._sum.costUsd ?? 0,
    },
    agents: agents.map((a) => ({
      id: a.id,
      slug: a.slug,
      name: a.name,
      role: a.role,
      specialty: a.specialty,
      description: a.description,
      model: provider.isMock ? a.model : routeLabel(a.slug),
      autonomy: a.autonomy,
      status: a.status,
      isOrchestrator: a.isOrchestrator,
      isReviewer: a.isReviewer,
      color: a.avatarColor,
      department: { slug: a.department.slug, name: a.department.name, color: a.department.color },
      tools: a.permissions.map((p) => ({ slug: p.tool.slug, name: p.tool.name, sensitive: p.tool.sensitive })),
      costUsd: cost.get(a.id)?.usd ?? 0,
      runs: cost.get(a.id)?.runs ?? 0,
      recent: events
        .filter((e) => e.agentId === a.id)
        .slice(0, 6)
        .map((e) => ({ id: e.id, type: e.type, summary: e.summary, at: e.createdAt.toISOString() })),
      messages: messages
        .filter((m) => m.fromAgentId === a.id)
        .slice(0, 4)
        .map((m) => ({ id: m.id, kind: m.kind, content: m.content.slice(0, 400), at: m.createdAt.toISOString(), to: m.toAgent?.name ?? null })),
    })),
    visuals: derived.agents,
    flows: derived.flows,
    missions: missions
      .filter((m) => (ACTIVE as readonly string[]).includes(m.status))
      .map((m) => ({
        id: m.id,
        title: m.title,
        status: m.status,
        progress: m.tasks.length ? m.tasks.filter((t) => t.status === "DONE" || t.status === "CANCELLED").length / m.tasks.length : 0,
      })),
    deliveries: {
      inReview: deliveryGroups.find((g) => g.status === "IN_REVIEW")?._count._all ?? 0,
      awaitingApproval: deliveryGroups.find((g) => g.status === "AWAITING_APPROVAL")?._count._all ?? 0,
    },
  };
}
