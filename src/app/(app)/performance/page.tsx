import Link from "next/link";
import { Badge, Card, Empty, PageHeader, SectionTitle, Stat, dateTime, money } from "@/components/ui";
import { StageTokensTable } from "@/components/StageTokens";
import { BenchmarkButton } from "@/components/llm/BenchmarkButton";
import { missionStatusLabel } from "@/domain/labels";
import { prisma } from "@/persistence/db";
import { PERIOD_LABEL, performanceData, type Period, type PerfRow } from "@/lib/performance";
import { BENCH_CASES, benchmarkRunning, benchmarkTargets, type BenchTarget, type CaseResult } from "@/lib/benchmark";
import { ensureLlmSettings } from "@/lib/llm-server";
import { providerInfo } from "@/lib/runtime";
import type { MissionStatus } from "@/domain/types";

export const dynamic = "force-dynamic";

const pct = (n: number) => `${Math.round(n * 100)}%`;
const secs = (ms: number) => (ms >= 10_000 ? `${(ms / 1000).toFixed(0)} s` : `${(ms / 1000).toFixed(1)} s`);

function PerfTable({ rows, first }: { rows: PerfRow[]; first: string }) {
  if (!rows.length) return <Empty>Nenhuma chamada no período.</Empty>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[900px] text-sm">
        <thead>
          <tr className="text-left text-[11px] uppercase tracking-wider text-slate-500">
            <th className="py-2 pr-3">{first}</th>
            <th className="py-2 pr-3 text-right">Chamadas</th>
            <th className="py-2 pr-3 text-right">Sucesso</th>
            <th className="py-2 pr-3 text-right">Latência média</th>
            <th className="py-2 pr-3 text-right">p95</th>
            <th className="py-2 pr-3 text-right">Tokens ent/saí</th>
            <th className="py-2 pr-3 text-right">Retries</th>
            <th className="py-2 pr-3 text-right">Fallbacks</th>
            <th className="py-2 pr-3 text-right">Erros de cota</th>
            <th className="py-2 pr-3 text-right">Bloqueadas</th>
            <th className="py-2 text-right">Missões</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-t border-white/5">
              <td className="py-2 pr-3 font-medium text-white">{r.label}</td>
              <td className="py-2 pr-3 text-right">{r.calls}</td>
              <td className={`py-2 pr-3 text-right ${r.successRate < 0.8 && r.calls ? "text-amber-300" : "text-emerald-300"}`}>{pct(r.successRate)}</td>
              <td className="py-2 pr-3 text-right">{secs(r.avgLatencyMs)}</td>
              <td className="py-2 pr-3 text-right">{secs(r.p95LatencyMs)}</td>
              <td className="py-2 pr-3 text-right text-slate-300">
                {r.inputTokens.toLocaleString("pt-BR")}/{r.outputTokens.toLocaleString("pt-BR")}
              </td>
              <td className="py-2 pr-3 text-right">{r.retries}</td>
              <td className="py-2 pr-3 text-right">{r.fallbacks}</td>
              <td className={`py-2 pr-3 text-right ${r.quotaErrors ? "text-amber-300" : ""}`}>{r.quotaErrors}</td>
              <td className={`py-2 pr-3 text-right ${r.blocked ? "text-rose-300" : ""}`}>{r.blocked}</td>
              <td className="py-2 text-right">{r.missions}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default async function PerformancePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const period: Period = sp.periodo === "24h" || sp.periodo === "30d" ? sp.periodo : "7d";
  const missionId = sp.missao || null;
  const agentSlug = sp.agente || null;
  await ensureLlmSettings();
  const [d, recentMissions, benches] = await Promise.all([
    performanceData({ period, missionId, agentSlug }),
    prisma.mission.findMany({ orderBy: { createdAt: "desc" }, take: 40, select: { id: true, title: true } }),
    prisma.benchmarkRun.findMany({ orderBy: { startedAt: "desc" }, take: 5 }),
  ]);
  const info = providerInfo();
  const bt = benchmarkTargets();
  const running = !!benchmarkRunning() || benches.some((b) => b.status === "RUNNING");
  const qs = new URLSearchParams({ periodo: period, ...(missionId ? { missao: missionId } : {}), ...(agentSlug ? { agente: agentSlug } : {}) }).toString();

  return (
    <div className="space-y-6">
      <PageHeader
        title="Performance"
        subtitle="Como cada modelo e agente performa de verdade: chamadas, sucesso, latência, tokens, retries, fallbacks e esperas por cota. Toda chamada aos provedores é registrada (sem conteúdo nem chaves)."
        actions={
          <>
            <a className="btn-ghost" href={`/api/performance/export?format=md&${qs}`}>
              Exportar .md
            </a>
            <a className="btn-ghost" href={`/api/performance/export?format=csv&${qs}`}>
              Exportar .csv
            </a>
          </>
        }
      />

      <form className="card card-pad flex flex-wrap items-end gap-3" method="get">
        <label className="text-xs text-slate-400">
          Período
          <select name="periodo" defaultValue={period} className="input mt-1 block">
            {(Object.keys(PERIOD_LABEL) as Period[]).map((p) => (
              <option key={p} value={p}>
                {PERIOD_LABEL[p]}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs text-slate-400">
          Missão
          <select name="missao" defaultValue={missionId ?? ""} className="input mt-1 block max-w-xs">
            <option value="">todas</option>
            {recentMissions.map((m) => (
              <option key={m.id} value={m.id}>
                {m.title.slice(0, 60)}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs text-slate-400">
          Agente
          <select name="agente" defaultValue={agentSlug ?? ""} className="input mt-1 block">
            <option value="">todos</option>
            {d.agents.map((a) => (
              <option key={a.slug} value={a.slug}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        <button className="btn-primary">Filtrar</button>
        <Link href="/performance" className="text-xs text-slate-500 hover:text-white">
          limpar
        </Link>
        <span className="ml-auto">
          <Badge tone={info.isMock ? "border-amber-400/40 bg-amber-400/10 text-amber-300" : "border-emerald-400/40 bg-emerald-400/10 text-emerald-300"}>{info.label}</Badge>
        </span>
      </form>

      {d.simulated && (
        <div className="rounded-xl border border-amber-400/30 bg-amber-400/5 px-4 py-3 text-sm text-amber-200">
          Estes números vêm do modo simulação (MockProvider): servem para ver o painel funcionando, não medem modelo real. Configure uma chave em{" "}
          <Link href="/configuracoes/ia" className="underline">
            Provedores de IA
          </Link>
          .
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <Stat label="Chamadas" value={d.totals.calls.toLocaleString("pt-BR")} hint={PERIOD_LABEL[period]} />
        <Stat label="Taxa de sucesso" value={pct(d.totals.successRate)} accent="emerald" />
        <Stat label="Latência média / p95" value={`${secs(d.totals.avgLatencyMs)}`} hint={`p95 ${secs(d.totals.p95LatencyMs)}`} accent="violet" />
        <Stat label="Fallbacks / erros de cota" value={`${d.totals.fallbacks} / ${d.totals.quotaErrors}`} hint={`${d.totals.blocked} bloqueada(s)`} accent="amber" />
        <Stat label="Missões concluídas" value={String(d.totals.missionsCompleted)} hint={`${d.totals.tokens.toLocaleString("pt-BR")} tokens`} />
      </div>

      <Card>
        <SectionTitle>Por provedor / modelo</SectionTitle>
        <PerfTable rows={d.byModel} first="Provedor · modelo" />
      </Card>

      <Card>
        <SectionTitle>Por agente</SectionTitle>
        <PerfTable rows={d.byAgent} first="Agente" />
      </Card>

      <Card>
        <SectionTitle>Tokens por agente e etapa</SectionTitle>
        <StageTokensTable stages={d.stages} />
      </Card>

      <Card>
        <SectionTitle>Missões</SectionTitle>
        {d.missions.length === 0 ? (
          <Empty>Nenhuma missão no período.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-sm">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-wider text-slate-500">
                  <th className="py-2 pr-3">Missão</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3 text-right">Chamadas</th>
                  <th className="py-2 pr-3 text-right">Tokens ent/saí</th>
                  <th className="py-2 pr-3 text-right">Tempo de modelo</th>
                  <th className="py-2 pr-3 text-right">Tempo total</th>
                  <th className="py-2 pr-3 text-right">Fallbacks</th>
                  <th className="py-2 pr-3 text-right">Espera por cota</th>
                  <th className="py-2 text-right">Custo</th>
                </tr>
              </thead>
              <tbody>
                {d.missions.map((m) => (
                  <tr key={m.id} className="border-t border-white/5">
                    <td className="py-2 pr-3">
                      <Link href={`/missoes/${m.id}?aba=desempenho`} className="font-medium text-white hover:text-cyan-200">
                        {m.title}
                      </Link>
                      <div className="text-[11px] text-slate-500">{m.provider}</div>
                    </td>
                    <td className="py-2 pr-3 text-slate-300">{missionStatusLabel[m.status as MissionStatus] ?? m.status}</td>
                    <td className="py-2 pr-3 text-right">{m.calls}</td>
                    <td className="py-2 pr-3 text-right text-slate-300">
                      {m.inputTokens.toLocaleString("pt-BR")}/{m.outputTokens.toLocaleString("pt-BR")}
                    </td>
                    <td className="py-2 pr-3 text-right">{m.modelMinutes.toFixed(1)} min</td>
                    <td className="py-2 pr-3 text-right">{m.wallMinutes.toFixed(1)} min</td>
                    <td className="py-2 pr-3 text-right">{m.fallbacks}</td>
                    <td className={`py-2 pr-3 text-right ${m.quotaErrors ? "text-amber-300" : ""}`}>{m.quotaWaitMs ? secs(m.quotaWaitMs) : m.quotaErrors ? `${m.quotaErrors} erro(s)` : "—"}</td>
                    <td className="py-2 text-right">{money(m.costUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card>
        <SectionTitle action={<BenchmarkButton targets={bt.targets.map((t) => t.label)} profile={bt.profile} running={running} />}>Benchmark reproduzível</SectionTitle>
        <p className="mb-4 text-sm text-slate-400">
          As mesmas 3 missões de exemplo ({BENCH_CASES.map((c) => c.label.toLowerCase()).join(", ")}) em cada provedor disponível: tempo, tokens, sucesso e qualidade básica (saída válida, testes passando, revisão correta). Provedores agora:{" "}
          <span className="text-slate-200">{bt.targets.map((t) => t.label).join(" · ") || "nenhum"}</span>.
        </p>
        {benches.length === 0 ? (
          <Empty>Nenhum benchmark rodado ainda.</Empty>
        ) : (
          <div className="space-y-4">
            {benches.map((b) => {
              const results = (b.results as { target: BenchTarget; cases: CaseResult[] }[] | null) ?? [];
              return (
                <div key={b.id} className="rounded-xl border border-white/10 p-4">
                  <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-slate-400">
                    <Badge tone={b.status === "DONE" ? "border-emerald-400/40 text-emerald-300" : b.status === "RUNNING" ? "border-cyan-400/40 text-cyan-300" : "border-rose-400/40 text-rose-300"}>
                      {b.status === "DONE" ? "concluído" : b.status === "RUNNING" ? "rodando" : "erro"}
                    </Badge>
                    {b.profile === "mock" && <Badge tone="border-amber-400/40 bg-amber-400/10 text-amber-300">SIMULAÇÃO</Badge>}
                    <span>{dateTime(b.startedAt)}</span>
                    {b.startedBy && <span>por {b.startedBy}</span>}
                    {b.report && (
                      <a className="ml-auto text-cyan-300 hover:underline" href={`/api/llm/benchmark?id=${b.id}`}>
                        relatório .md
                      </a>
                    )}
                  </div>
                  {b.error && <p className="text-xs text-rose-300">{b.error}</p>}
                  <table className="w-full text-xs">
                    <tbody>
                      {results.flatMap((r) =>
                        r.cases.map((c) => (
                          <tr key={`${r.target.label}-${c.case}`} className="border-t border-white/5">
                            <td className="py-1.5 pr-2 text-slate-200">{r.target.label}</td>
                            <td className="py-1.5 pr-2 text-slate-400">{BENCH_CASES.find((x) => x.id === c.case)?.label}</td>
                            <td className="py-1.5 pr-2">{c.ok ? "✅" : "❌"}</td>
                            <td className="py-1.5 pr-2 text-slate-300">{c.error ?? c.quality}</td>
                            <td className="py-1.5 pr-2 text-right">{secs(c.latencyMs)}</td>
                            <td className="py-1.5 text-right text-slate-400">{c.inputTokens + c.outputTokens} tok</td>
                          </tr>
                        )),
                      )}
                    </tbody>
                  </table>
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}
