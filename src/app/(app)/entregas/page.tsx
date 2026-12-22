import Link from "next/link";
import { listDeliveries } from "@/lib/queries";
import { providerInfo } from "@/lib/runtime";
import { ensureLlmSettings } from "@/lib/llm-server";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Badge, Empty, MockBadge, PageHeader, dateTime, money } from "@/components/ui";
import { deliveryStatusLabel, deliveryStatusTone, prStatusLabel, testStatusLabel } from "@/domain/labels";
import { DemoDeliveryButton } from "@/components/code/DeliveryActions";

export const dynamic = "force-dynamic";

export default async function DeliveriesPage() {
  const [list] = await Promise.all([listDeliveries(), ensureLlmSettings()]);
  const mock = providerInfo().isMock;
  const live = list.some((d) => d.status === "IN_PROGRESS" || d.status === "IN_REVIEW");
  return (
    <>
      <PageHeader
        title="Entregas de código"
        subtitle="Tudo que a equipe entregou para você revisar: diff, testes, preview, artefatos e pull request. Nada é mesclado sem a sua aprovação."
        actions={
          <>
            <AutoRefresh active={live} />
            {mock && <DemoDeliveryButton />}
            <Link href="/missoes/nova" className="btn-ghost">
              + Missão de código
            </Link>
          </>
        }
      />
      {list.length === 0 ? (
        <Empty href="/repositorios" cta="Conectar repositório">
          Nenhuma entrega ainda. Conecte um repositório (ou crie um projeto novo) e escolha-o ao criar uma missão.
          {mock && " No modo simulação, use “Gerar entrega de exemplo” para ver o fluxo completo."}
        </Empty>
      ) : (
        <div className="card overflow-x-auto">
          <table className="w-full min-w-[860px] text-left text-sm">
            <thead className="text-[11px] uppercase tracking-wider text-slate-500">
              <tr className="border-b border-white/[0.06]">
                <th className="px-4 py-3 font-medium">Missão</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Repositório e branch</th>
                <th className="px-4 py-3 font-medium">Alterações</th>
                <th className="px-4 py-3 font-medium">Testes</th>
                <th className="px-4 py-3 font-medium">PR</th>
                <th className="px-4 py-3 text-right font-medium">Atualizada</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.04]">
              {list.map((d) => {
                const round = d.testRuns[0]?.round;
                const runs = d.testRuns.filter((t) => t.round === round);
                return (
                  <tr key={d.id} className={d.status === "AWAITING_APPROVAL" ? "bg-amber-400/[0.03]" : ""}>
                    <td className="px-4 py-3">
                      <Link href={`/missoes/${d.mission.id}?aba=entrega`} className="font-medium text-white hover:text-cyan-300">
                        {d.mission.title}
                      </Link>
                      <div className="mt-0.5 flex items-center gap-2 text-xs text-slate-500">
                        {money(d.mission.totalCostUsd)}
                        {d.isSimulated && <MockBadge />}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <Badge tone={deliveryStatusTone[d.status]}>{deliveryStatusLabel[d.status]}</Badge>
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <div className="text-slate-300">{d.repository.name}</div>
                      <code className="text-slate-500">{d.branch}</code>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-300">
                      {d._count.changes} arquivo(s) · {d._count.commits} commit(s)
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {runs.length === 0 ? (
                        <span className="text-slate-600">—</span>
                      ) : (
                        <span className="flex gap-1.5">
                          {runs.map((t, i) => (
                            <span key={i} className={testStatusLabel[t.status].tone} title={testStatusLabel[t.status].label}>
                              {testStatusLabel[t.status].icon}
                            </span>
                          ))}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {d.pullRequest?.number && d.pullRequest.url ? (
                        <a href={d.pullRequest.url} target="_blank" rel="noreferrer" className="text-cyan-300 hover:underline">
                          #{d.pullRequest.number} {prStatusLabel[d.pullRequest.status].toLowerCase()}
                        </a>
                      ) : (
                        <span className="text-slate-500">{d.pullRequest ? prStatusLabel[d.pullRequest.status] : "—"}</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right text-xs tabular-nums text-slate-500">{dateTime(d.updatedAt)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
