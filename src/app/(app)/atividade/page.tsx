import Link from "next/link";
import { getActivity } from "@/lib/queries";
import { Avatar, Badge, Empty, PageHeader, dateTime } from "@/components/ui";

export const dynamic = "force-dynamic";

const TONE: Record<string, string> = {
  PERMISSION_DENIED: "border-rose-400/40 text-rose-300",
  TASK_FAILED: "border-rose-400/40 text-rose-300",
  RUN_FAILED: "border-rose-400/40 text-rose-300",
  RUN_TIMEOUT: "border-rose-400/40 text-rose-300",
  MISSION_FAILED: "border-rose-400/40 text-rose-300",
  MISSION_BLOCKED: "border-rose-400/40 text-rose-300",
  GUARD_TRIGGERED: "border-amber-400/40 text-amber-300",
  APPROVAL_REQUESTED: "border-amber-400/40 text-amber-300",
  TASK_RETURNED: "border-violet-400/40 text-violet-300",
  TASK_APPROVED: "border-emerald-400/40 text-emerald-300",
  MISSION_COMPLETED: "border-emerald-400/40 text-emerald-300",
};

export default async function ActivityPage() {
  const events = await getActivity();
  return (
    <>
      <PageHeader title="Logs e atividade" subtitle="Registro cronológico de tudo o que os agentes e o orquestrador fizeram (últimos 300 eventos)." />
      {events.length === 0 ? (
        <Empty>Sem eventos ainda.</Empty>
      ) : (
        <div className="card overflow-hidden">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-white/[0.06] text-xs text-slate-500">
              <tr>
                <th className="px-5 py-3 font-medium">Quando</th>
                <th className="px-5 py-3 font-medium">Evento</th>
                <th className="px-5 py-3 font-medium">Agente</th>
                <th className="px-5 py-3 font-medium">Descrição</th>
                <th className="px-5 py-3 font-medium">Missão</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.04]">
              {events.map((e) => (
                <tr key={e.id} className="align-top">
                  <td className="whitespace-nowrap px-5 py-2.5 text-xs tabular-nums text-slate-500">{dateTime(e.createdAt)}</td>
                  <td className="px-5 py-2.5">
                    <Badge tone={TONE[e.type]}>{e.type.toLowerCase().replaceAll("_", " ")}</Badge>
                  </td>
                  <td className="whitespace-nowrap px-5 py-2.5 text-xs text-slate-300">
                    {e.agent ? (
                      <span className="flex items-center gap-1.5">
                        <Avatar name={e.agent.name} color={e.agent.avatarColor} size={18} />
                        {e.agent.name}
                      </span>
                    ) : (
                      <span className="text-slate-600">sistema</span>
                    )}
                  </td>
                  <td className="px-5 py-2.5 text-slate-300">{e.summary}</td>
                  <td className="px-5 py-2.5 text-xs">
                    {e.mission && (
                      <Link href={`/missoes/${e.mission.id}`} className="text-cyan-300 hover:underline">
                        {e.mission.title}
                      </Link>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
