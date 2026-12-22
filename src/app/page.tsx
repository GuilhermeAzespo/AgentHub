import Link from "next/link";
import { getDashboard } from "@/lib/queries";
import { AutoRefresh } from "@/components/AutoRefresh";
import { LIVE_STATUSES, MissionStatusBadge, Progress } from "@/components/MissionBits";
import { Avatar, Card, Empty, PageHeader, SectionTitle, Stat, StatusDot, money, timeOnly } from "@/components/ui";
import { approvalKindLabel, taskStatusLabel } from "@/domain/labels";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const d = await getDashboard();
  const live = d.missions.some((m) => LIVE_STATUSES.includes(m.status)) || d.workingAgents > 0;

  return (
    <>
      <PageHeader
        title="Dashboard da corporação"
        subtitle="Visão geral das missões, da equipe de agentes e do que está esperando sua decisão."
        actions={<AutoRefresh active={live} intervalMs={2500} />}
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <Stat label="Missões ativas" value={d.activeMissions} hint={`${d.totalMissions} no total`} />
        <Stat label="Tarefas em andamento" value={d.tasksInProgress} accent="violet" />
        <Stat label="Agentes trabalhando" value={`${d.workingAgents}/${d.agents.length}`} accent="emerald" />
        <Stat label="Custo acumulado" value={money(d.totalCostUsd)} hint={`${d.totalTokens.toLocaleString("pt-BR")} tokens`} />
        <Stat label="Aprovações pendentes" value={d.pendingApprovals.length} accent="amber" />
      </div>

      <div className="mt-8 grid gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <SectionTitle action={<Link href="/missoes" className="text-xs text-cyan-300 hover:underline">ver todas</Link>}>
            Missões recentes
          </SectionTitle>
          {d.missions.length === 0 ? (
            <Empty href="/missoes/nova" cta="Criar a primeira missão">Nenhuma missão ainda. Dê uma missão ao Atlas.</Empty>
          ) : (
            <ul className="divide-y divide-white/[0.05]">
              {d.missions.map((m) => (
                <li key={m.id}>
                  <Link href={`/missoes/${m.id}`} className="grid gap-2 py-3.5 transition hover:opacity-90 sm:grid-cols-[1fr_auto] sm:items-center">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-medium text-white">{m.title}</span>
                        <MissionStatusBadge status={m.status} />
                      </div>
                      <div className="mt-2 max-w-md">
                        <Progress tasks={m.tasks} />
                      </div>
                    </div>
                    <div className="text-right text-xs text-slate-400">{money(m.totalCostUsd)}</div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <SectionTitle action={<Link href="/aprovacoes" className="text-xs text-cyan-300 hover:underline">abrir</Link>}>
            Esperando sua decisão
          </SectionTitle>
          {d.pendingApprovals.length === 0 ? (
            <p className="text-sm text-slate-500">Nada pendente.</p>
          ) : (
            <ul className="grid gap-3">
              {d.pendingApprovals.map((a) => (
                <li key={a.id} className="rounded-xl border border-amber-400/20 bg-amber-400/[0.05] p-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-300">{approvalKindLabel[a.kind]}</div>
                  <div className="mt-1 text-sm text-white">{a.title}</div>
                  <div className="mt-1 text-xs text-slate-500">{a.mission.title}</div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="xl:col-span-2">
          <SectionTitle action={<Link href="/equipe" className="text-xs text-cyan-300 hover:underline">organograma</Link>}>
            Equipe agora
          </SectionTitle>
          <div className="grid gap-3 sm:grid-cols-2">
            {d.agents.map((a) => (
              <div key={a.id} className="flex items-center gap-3 rounded-xl border border-white/[0.05] bg-white/[0.02] p-3">
                <Avatar name={a.name} color={a.avatarColor} size={36} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-white">{a.name}</span>
                    <StatusDot status={a.status} withLabel />
                  </div>
                  <div className="truncate text-xs text-slate-500">
                    {a.assignedTasks[0] ? `${taskStatusLabel[a.assignedTasks[0].status]}: ${a.assignedTasks[0].title}` : a.role}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </Card>

        <Card>
          <SectionTitle action={<Link href="/atividade" className="text-xs text-cyan-300 hover:underline">tudo</Link>}>
            Atividade recente
          </SectionTitle>
          {d.events.length === 0 ? (
            <p className="text-sm text-slate-500">Sem atividade ainda.</p>
          ) : (
            <ul className="grid gap-3">
              {d.events.map((e) => (
                <li key={e.id} className="flex gap-3 text-xs">
                  <span className="w-14 shrink-0 tabular-nums text-slate-500">{timeOnly(e.createdAt)}</span>
                  <span className="text-slate-300">{e.summary}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
