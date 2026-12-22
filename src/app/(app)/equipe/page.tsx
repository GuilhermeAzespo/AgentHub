import Link from "next/link";
import { getTeam } from "@/lib/queries";
import { Avatar, Badge, Empty, PageHeader, StatusDot } from "@/components/ui";
import { taskStatusLabel } from "@/domain/labels";
import { providerInfo } from "@/lib/runtime";
import { ensureLlmSettings } from "@/lib/llm-server";
import { routeLabel } from "@/lib/office-data";

export const dynamic = "force-dynamic";

type Dept = Awaited<ReturnType<typeof getTeam>>[number];
type AgentRow = Dept["agents"][number];

function AgentCard({ agent, deptColor, highlight = false, model }: { agent: AgentRow; deptColor: string; highlight?: boolean; model: string }) {
  const current = agent.assignedTasks[0];
  return (
    <div className={`card card-pad relative flex flex-col gap-4 ${highlight ? "shadow-glow ring-1 ring-cyan-400/30" : ""}`}>
      <div className="absolute inset-x-5 top-0 h-px" style={{ background: `linear-gradient(90deg, ${deptColor}, transparent)` }} />
      <div className="flex items-start gap-3">
        <Avatar name={agent.name} color={agent.avatarColor} size={48} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-display text-lg font-bold text-white">{agent.name}</h3>
            <StatusDot status={agent.status} withLabel />
          </div>
          <div className="text-sm text-cyan-200/90">{agent.role}</div>
          <div className="text-xs text-slate-500">{agent.specialty}</div>
        </div>
      </div>
      <p className="text-sm text-slate-400">{agent.description}</p>
      <Link href="/configuracoes/ia" className="text-xs text-slate-400 hover:text-white" title="Trocar em Provedores de IA">
        <span className="text-slate-500">Modelo:</span> {model}
      </Link>
      <div className="flex flex-wrap gap-1.5">
        {agent.permissions.map((p) => (
          <Badge key={p.toolId} tone={p.tool.sensitive ? "border-amber-400/40 text-amber-300" : "border-white/10 text-slate-400"}>
            {p.tool.sensitive && "⚠ "}
            {p.tool.name}
          </Badge>
        ))}
      </div>
      <div className="mt-auto rounded-xl bg-white/[0.03] px-3 py-2 text-xs">
        {current ? (
          <Link href={`/missoes/${current.mission.id}`} className="text-slate-300 hover:text-white">
            <span className="text-slate-500">{taskStatusLabel[current.status]}:</span> {current.title}
          </Link>
        ) : (
          <span className="text-slate-500">Sem tarefa no momento · {agent._count.assignedTasks} concluída(s)</span>
        )}
      </div>
    </div>
  );
}

export default async function TeamPage() {
  const [depts] = await Promise.all([getTeam(), ensureLlmSettings()]);
  const mock = providerInfo().isMock;
  const modelOf = (a: AgentRow) => (mock ? `${a.model} (simulado)` : routeLabel(a.slug));
  const all = depts.flatMap((d) => d.agents.map((a) => ({ a, color: d.color })));
  const ceo = all.find((x) => x.a.isOrchestrator);
  const others = depts.filter((d) => d.agents.some((a) => !a.isOrchestrator));

  return (
    <>
      <PageHeader
        title="Organograma"
        subtitle="Atlas coordena a corporação; cada departamento tem agentes com cargo, ferramentas permitidas e limites próprios. Ferramentas marcadas com ⚠ exigem aprovação humana."
      />
      {all.length === 0 ? (
        <Empty>Nenhum agente cadastrado. Rode o seed (<code>npm run db:seed</code> ou RUN_SEED=true).</Empty>
      ) : (
        <>
          {ceo && (
            <div className="mx-auto max-w-md">
              <AgentCard agent={ceo.a} deptColor={ceo.color} highlight model={modelOf(ceo.a)} />
            </div>
          )}
          <div className="relative mx-auto my-6 h-8 w-px bg-gradient-to-b from-cyan-400/60 to-violet-400/30" />
          <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-3">
            {others.map((d) => (
              <section key={d.id}>
                <div className="mb-3 flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full" style={{ background: d.color }} />
                  <h2 className="label">{d.name}</h2>
                </div>
                <div className="grid gap-4">
                  {d.agents
                    .filter((a) => !a.isOrchestrator)
                    .map((a) => (
                      <AgentCard key={a.id} agent={a} deptColor={d.color} model={modelOf(a)} />
                    ))}
                </div>
              </section>
            ))}
          </div>
        </>
      )}
    </>
  );
}
