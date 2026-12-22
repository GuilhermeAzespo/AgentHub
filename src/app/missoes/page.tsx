import Link from "next/link";
import { listMissions } from "@/lib/queries";
import { AutoRefresh } from "@/components/AutoRefresh";
import { LIVE_STATUSES, MissionStatusBadge, Progress } from "@/components/MissionBits";
import { Badge, Empty, PageHeader, dateTime, money } from "@/components/ui";

export const dynamic = "force-dynamic";

export default async function MissionsPage() {
  const missions = await listMissions();
  return (
    <>
      <PageHeader
        title="Missões"
        subtitle="Cada missão é um objetivo entregue ao Atlas, com prazo, orçamento e nível de autonomia."
        actions={
          <>
            <AutoRefresh active={missions.some((m) => LIVE_STATUSES.includes(m.status))} />
            <Link href="/missoes/nova" className="btn-primary">+ Nova missão</Link>
          </>
        }
      />
      {missions.length === 0 ? (
        <Empty href="/missoes/nova" cta="Criar missão">Nenhuma missão ainda.</Empty>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {missions.map((m) => (
            <Link key={m.id} href={`/missoes/${m.id}`} className="card card-pad block transition hover:border-cyan-400/30">
              <div className="flex items-start justify-between gap-3">
                <h3 className="font-display text-lg font-semibold text-white">{m.title}</h3>
                <MissionStatusBadge status={m.status} />
              </div>
              <p className="mt-2 line-clamp-2 text-sm text-slate-400">{m.objective}</p>
              <div className="mt-4">
                <Progress tasks={m.tasks} />
              </div>
              <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-500">
                <span>Criada {dateTime(m.createdAt)}</span>
                <span>Prazo {m.deadline ? dateTime(m.deadline) : "—"}</span>
                <span>
                  {money(m.totalCostUsd)} / {money(m.costLimitUsd)}
                </span>
                {m._count.approvals > 0 && (
                  <Badge tone="border-amber-400/40 text-amber-300">{m._count.approvals} aprovação(ões) pendente(s)</Badge>
                )}
              </div>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}
