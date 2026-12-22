import Link from "next/link";
import { getBoard } from "@/lib/queries";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Avatar, Badge, PageHeader } from "@/components/ui";
import type { TaskStatus } from "@/domain/types";

export const dynamic = "force-dynamic";

const COLUMNS: { title: string; statuses: TaskStatus[]; accent: string }[] = [
  { title: "A fazer", statuses: ["TODO"], accent: "bg-slate-400" },
  { title: "Fazendo", statuses: ["IN_PROGRESS"], accent: "bg-cyan-400" },
  { title: "Em revisão", statuses: ["IN_REVIEW"], accent: "bg-violet-400" },
  { title: "Aguardando aprovação", statuses: ["AWAITING_APPROVAL"], accent: "bg-amber-400" },
  { title: "Concluído", statuses: ["DONE", "CANCELLED", "FAILED"], accent: "bg-emerald-400" },
];

export default async function BoardPage({ searchParams }: { searchParams: Promise<{ missao?: string }> }) {
  const { missao } = await searchParams;
  const { tasks, missions } = await getBoard(missao);
  const live = tasks.some((t) => t.status === "IN_PROGRESS" || t.status === "IN_REVIEW");

  return (
    <>
      <PageHeader
        title="Quadro de tarefas"
        subtitle="Kanban de todas as tarefas delegadas pelos agentes."
        actions={<AutoRefresh active={live} />}
      />
      <div className="mb-6 flex flex-wrap gap-2">
        <Link href="/tarefas" className={`rounded-lg px-3 py-1.5 text-xs ${!missao ? "bg-cyan-400/15 text-cyan-200" : "bg-white/[0.04] text-slate-400"}`}>
          Todas
        </Link>
        {missions.map((m) => (
          <Link
            key={m.id}
            href={`/tarefas?missao=${m.id}`}
            className={`max-w-[220px] truncate rounded-lg px-3 py-1.5 text-xs ${missao === m.id ? "bg-cyan-400/15 text-cyan-200" : "bg-white/[0.04] text-slate-400"}`}
          >
            {m.title}
          </Link>
        ))}
      </div>
      <div className="grid gap-4 overflow-x-auto md:grid-cols-5">
        {COLUMNS.map((col) => {
          const items = tasks.filter((t) => col.statuses.includes(t.status));
          return (
            <div key={col.title} className="min-w-[220px] rounded-2xl border border-white/[0.05] bg-navy-900/40 p-3">
              <div className="mb-3 flex items-center gap-2 px-1">
                <span className={`h-2 w-2 rounded-full ${col.accent}`} />
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">{col.title}</span>
                <span className="ml-auto text-xs text-slate-500">{items.length}</span>
              </div>
              <div className="grid gap-2.5">
                {items.map((t) => (
                  <Link
                    key={t.id}
                    href={`/missoes/${t.mission.id}`}
                    className="rounded-xl border border-white/[0.06] bg-navy-850 p-3 transition hover:border-cyan-400/30"
                  >
                    <div className="text-sm font-medium text-white">{t.title}</div>
                    <div className="mt-1 truncate text-[11px] text-slate-500">{t.mission.title}</div>
                    <div className="mt-3 flex items-center justify-between">
                      <span className="flex items-center gap-1.5 text-xs text-slate-400">
                        <Avatar name={t.assignee.name} color={t.assignee.avatarColor} size={20} />
                        {t.assignee.name}
                      </span>
                      {t.status === "FAILED" && <Badge tone="border-rose-400/40 text-rose-300">falhou</Badge>}
                      {t.status === "CANCELLED" && <Badge>cancelada</Badge>}
                      {t.attempts > 1 && t.status !== "FAILED" && <Badge tone="border-violet-400/40 text-violet-300">{t.attempts}ª tentativa</Badge>}
                    </div>
                  </Link>
                ))}
                {items.length === 0 && <div className="px-1 py-4 text-center text-xs text-slate-600">vazio</div>}
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}
