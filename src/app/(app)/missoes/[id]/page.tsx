import Link from "next/link";
import { notFound } from "next/navigation";
import { getMissionDetail } from "@/lib/queries";
import { isMissionRunning } from "@/orchestrator/engine";
import { AutoRefresh } from "@/components/AutoRefresh";
import { ApprovalActions, LifeActions } from "@/components/Actions";
import { deriveMissionLife } from "@/domain/lifecycle";
import { ITERATION_MEANING } from "@/orchestrator/progress";
import { StageTokensTable } from "@/components/StageTokens";
import { LIVE_STATUSES, MissionStatusBadge, Progress, TaskStatusBadge } from "@/components/MissionBits";
import { Avatar, Badge, Card, MockBadge, PageHeader, SectionTitle, dateOnly, money, timeOnly } from "@/components/ui";
import { approvalKindLabel, approvalStatusLabel, missionAutonomyLabel } from "@/domain/labels";
import { DeliveryPanel } from "@/components/code/DeliveryPanel";
import { missionTimeline } from "@/lib/performance";

export const dynamic = "force-dynamic";

const messageKindLabel: Record<string, string> = {
  PLAN: "Plano",
  DELEGATION: "Delegação",
  PROGRESS: "Progresso",
  RESULT: "Entrega",
  REVIEW: "Revisão",
  SYSTEM: "Sistema",
  FINAL: "Resultado final",
};

export default async function MissionDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ aba?: string; parte?: string; commit?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const m = await getMissionDetail(id);
  if (!m) notFound();
  const hasCode = !!m.workspace;
  const tab = hasCode && sp.aba === "entrega" ? "entrega" : sp.aba === "desempenho" ? "desempenho" : "visao";

  const running = isMissionRunning(m.id);
  const live = running || LIVE_STATUSES.includes(m.status);
  const isMock = m.runs.some((r) => r.isMock) || m.provider === "mock";
  const terminal = ["COMPLETED", "FAILED", "CANCELLED"].includes(m.status);
  const pending = m.approvals.filter((a) => a.status === "PENDING");
  const life = deriveMissionLife({
    ...m,
    pending: pending.map((a) => a.kind),
    runningHere: running,
    workspace: m.workspace ? { status: m.workspace.status, changes: m.workspace._count.changes, commits: m.workspace._count.commits } : null,
  });
  const costPct = Math.min(100, (m.totalCostUsd / m.costLimitUsd) * 100);

  return (
    <>
      <div className="mb-3 text-xs text-slate-500">
        <Link href="/missoes" className="hover:text-slate-300">Missões</Link> / {m.title}
      </div>
      <PageHeader
        title={m.title}
        subtitle={m.objective}
        actions={
          <>
            <AutoRefresh active={live} />
            <LifeActions missionId={m.id} actions={life.actions} />
          </>
        }
      />

      <div className="grid gap-4 md:grid-cols-4">
        <Card>
          <div className="label">Status</div>
          <div className="mt-3 flex items-center gap-2">
            <Badge tone={life.tone}>{life.label}</Badge>
            {isMock && <MockBadge />}
          </div>
          <div className="mt-2 text-xs text-slate-400">{life.detail}</div>
          <div className="mt-3 text-xs text-slate-500">Provedor: {m.provider}</div>
          {life.host && (
            <div className="mt-1 text-xs text-slate-500">
              Rodando em <Link href="/configuracoes/workers" className="text-slate-300 hover:text-cyan-300">{life.host}</Link>
            </div>
          )}
        </Card>
        <Card>
          <div className="label">Progresso</div>
          <div className="mt-4">
            <Progress tasks={m.tasks} />
          </div>
          <div className="mt-3 text-xs text-slate-500" title={ITERATION_MEANING}>
            Iterações {m.iterations}/{m.maxIterations} · chamadas {m.calls}/{m.maxCalls}
          </div>
          <div className="mt-1 text-[11px] text-slate-600">{ITERATION_MEANING}</div>
        </Card>
        <Card>
          <div className="label">Custo {isMock && "(simulado)"}</div>
          <div className="mt-2 font-display text-2xl font-bold text-white">{money(m.totalCostUsd)}</div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
            <div className={`h-full ${costPct >= 100 ? "bg-rose-400" : "bg-cyan-400"}`} style={{ width: `${costPct}%` }} />
          </div>
          <div className="mt-2 text-xs text-slate-500">
            limite {money(m.costLimitUsd)} · {m.totalTokens.toLocaleString("pt-BR")} tokens
          </div>
        </Card>
        <Card>
          <div className="label">Prazo e autonomia</div>
          <div className="mt-3 text-sm text-white">{m.deadline ? dateOnly(m.deadline) : "Sem prazo"}</div>
          <div className="mt-2 text-xs text-slate-500">{missionAutonomyLabel[m.autonomy]}</div>
        </Card>
      </div>

      {!["running", "completed"].includes(life.key) && pending.length === 0 && (
        <div
          className={`mt-6 rounded-xl border px-4 py-3 text-sm ${life.key === "stalled" || life.key === "failed" ? "border-rose-400/30 bg-rose-500/[0.05] text-rose-200" : "border-amber-400/30 bg-amber-400/[0.05] text-amber-200"}`}
          role="status"
        >
          <span className="font-semibold">{life.label}.</span> {life.detail}
          {m.resumeAt && m.status === "PAUSED" && <> · retomada automática prevista às {timeOnly(m.resumeAt)}</>}
          <div className="mt-1 text-xs opacity-80">Próximo passo: {life.next}</div>
        </div>
      )}

      {pending.length > 0 && (
        <div className="mt-6 grid gap-4 md:grid-cols-2">
          {pending.map((a) => (
            <div key={a.id} className="card card-pad border-amber-400/30 bg-amber-400/[0.04]">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                {approvalKindLabel[a.kind]} · aguardando você
              </div>
              <div className="mt-2 font-semibold text-white">{a.title}</div>
              <p className="mt-1 text-sm text-slate-400">{a.reason}</p>
              {a.kind === "MERGE" ? (
                tab !== "entrega" && (
                  <Link href={`/missoes/${m.id}?aba=entrega`} className="btn-primary mt-4 inline-flex">
                    Revisar entrega de código
                  </Link>
                )
              ) : (
                <ApprovalActions approvalId={a.id} kind={a.kind} payload={a.payload} />
              )}
            </div>
          ))}
        </div>
      )}

      {(
        <nav className="mt-8 flex gap-2" aria-label="Seções da missão">
          {[
            { key: "visao", label: "Visão geral", href: `/missoes/${m.id}` },
            { key: "desempenho", label: "Desempenho", href: `/missoes/${m.id}?aba=desempenho` },
            ...(hasCode ? [{ key: "entrega", label: "Entrega de código", href: `/missoes/${m.id}?aba=entrega` }] : []),
          ].map((t) => (
            <Link
              key={t.key}
              href={t.href}
              scroll={false}
              aria-current={tab === t.key ? "page" : undefined}
              className={`rounded-xl px-4 py-2 text-sm font-medium transition ${
                tab === t.key ? "bg-gradient-to-r from-cyan-400/15 to-violet-400/10 text-white ring-1 ring-cyan-400/25" : "text-slate-400 hover:bg-white/[0.04] hover:text-slate-200"
              }`}
            >
              {t.label}
            </Link>
          ))}
        </nav>
      )}

      {tab === "entrega" ? (
        <div className="mt-4">
          <DeliveryPanel mission={m} part={sp.parte ?? "resumo"} commitId={sp.commit} />
        </div>
      ) : tab === "desempenho" ? (
        <PerformanceSection m={m} />
      ) : (
        <>
          <OverviewSections m={m} isMock={isMock} />
        </>
      )}
    </>
  );
}

type MissionDetail = NonNullable<Awaited<ReturnType<typeof getMissionDetail>>>;

const secs = (ms: number) => `${(ms / 1000).toFixed(ms >= 10_000 ? 0 : 1)} s`;
const callTone: Record<string, string> = {
  SUCCESS: "text-emerald-300",
  ERROR: "text-rose-300",
  BLOCKED: "text-rose-300",
  SKIPPED: "text-slate-500",
  INVALID: "text-amber-300",
};

async function PerformanceSection({ m }: { m: MissionDetail }) {
  const t = await missionTimeline(m.id);
  const pctOf = (used: number, max: number) => (max > 0 ? Math.min(100, Math.round((used / max) * 100)) : 0);
  const usage = [
    { label: "Chamadas", used: m.calls, max: m.maxCalls, fmt: (n: number) => String(n) },
    { label: "Tokens de entrada", used: m.inputTokens, max: m.maxInputTokens, fmt: (n: number) => n.toLocaleString("pt-BR") },
    { label: "Tokens de saída", used: m.outputTokens, max: m.maxOutputTokens, fmt: (n: number) => n.toLocaleString("pt-BR") },
    { label: "Tempo de modelo (min)", used: Math.round(m.modelMs / 60_000), max: m.maxMinutes, fmt: (n: number) => String(n) },
  ];
  const maxMs = Math.max(1, ...t.agents.map((a) => a.ms));
  return (
    <div className="mt-4 grid gap-6">
      <Card>
        <SectionTitle action={<Link href={`/performance?missao=${m.id}`} className="text-xs text-cyan-300 hover:underline">ver no painel Performance</Link>}>
          Consumo e limites da missão
        </SectionTitle>
        <div className="grid gap-4 md:grid-cols-4">
          {usage.map((u) => (
            <div key={u.label}>
              <div className="text-xs text-slate-400">{u.label}</div>
              <div className="mt-1 text-lg font-semibold text-white">
                {u.fmt(u.used)} <span className="text-xs font-normal text-slate-500">/ {u.fmt(u.max)}</span>
              </div>
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
                <div className={`h-full ${pctOf(u.used, u.max) >= 100 ? "bg-rose-400" : "bg-cyan-400"}`} style={{ width: `${pctOf(u.used, u.max)}%` }} />
              </div>
            </div>
          ))}
        </div>
        <p className="mt-3 text-xs text-slate-500">
          Limite por agente: {m.maxCallsPerAgent} chamadas. {m.sensitive ? (m.allowDataUse ? "Missão sensível — uso de provedores que treinam com dados foi autorizado." : "Missão sensível — provedores que podem usar os dados (Gemini gratuito) ficam bloqueados.") : ""}
        </p>
      </Card>

      <Card>
        <SectionTitle>Tokens por agente e etapa</SectionTitle>
        <StageTokensTable stages={t.stages} limit={30} />
      </Card>

      <Card>
        <SectionTitle>Tempo por agente</SectionTitle>
        {t.agents.length === 0 ? (
          <p className="text-sm text-slate-500">Nenhuma chamada registrada ainda.</p>
        ) : (
          <ul className="grid gap-3">
            {t.agents.map((a) => (
              <li key={a.slug} className="grid gap-1">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <Avatar name={a.name} color={a.color} size={20} />
                  <span className="font-medium text-white">{a.name}</span>
                  <span className="text-xs text-slate-400">
                    {secs(a.ms)} · {a.calls} chamada(s) · {a.runs} execução(ões)
                    {a.fallbacks ? ` · ${a.fallbacks} fallback(s)` : ""}
                    {a.quota ? ` · ${a.quota} erro(s) de cota` : ""}
                    {a.waitMs ? ` · ${secs(a.waitMs)} esperando cota` : ""}
                  </span>
                  <span className="ml-auto text-[11px] text-slate-500">{a.models.join(", ")}</span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
                  <div className="h-full rounded-full" style={{ width: `${(a.ms / maxMs) * 100}%`, background: a.color }} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card>
        <SectionTitle>Chamadas em ordem</SectionTitle>
        {t.calls.length === 0 ? (
          <p className="text-sm text-slate-500">Nenhuma chamada registrada ainda.</p>
        ) : (
          <div className="max-h-[560px] overflow-auto">
            <table className="w-full min-w-[760px] text-left text-xs">
              <thead className="sticky top-0 bg-[#0b1020] text-slate-500">
                <tr>
                  <th className="pb-2 font-medium">Hora</th>
                  <th className="pb-2 font-medium">Agente</th>
                  <th className="pb-2 font-medium">Etapa</th>
                  <th className="pb-2 font-medium">Provedor · modelo</th>
                  <th className="pb-2 font-medium">Resultado</th>
                  <th className="pb-2 text-right font-medium">Latência</th>
                  <th className="pb-2 text-right font-medium">Tokens</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.04] text-slate-300">
                {t.calls.map((c) => (
                  <tr key={c.id}>
                    <td className="py-1.5 tabular-nums text-slate-500">{timeOnly(c.at)}</td>
                    <td className="py-1.5">{c.agent}</td>
                    <td className="py-1.5 text-slate-400">{c.purpose}</td>
                    <td className="py-1.5">
                      {c.provider} · {c.model}
                      {c.isFallback && <Badge tone="ml-1 border-violet-400/40 text-violet-300">fallback</Badge>}
                      {c.retryIndex > 0 && <Badge tone="ml-1 border-slate-500/40 text-slate-400">retry {c.retryIndex}</Badge>}
                      {c.repair && <Badge tone="ml-1 border-amber-400/40 text-amber-300">reparo</Badge>}
                      {c.cached && <Badge tone="ml-1 border-cyan-400/40 text-cyan-300">cache</Badge>}
                    </td>
                    <td className={`py-1.5 ${callTone[c.status] ?? ""}`} title={c.error ?? undefined}>
                      {c.status.toLowerCase()}
                      {c.errorKind ? ` (${c.errorKind})` : ""}
                    </td>
                    <td className="py-1.5 text-right tabular-nums">
                      {secs(c.latencyMs)}
                      {c.waitMs ? <span className="text-slate-500"> +{secs(c.waitMs)} fila</span> : null}
                    </td>
                    <td className="py-1.5 text-right tabular-nums">{c.tokens.toLocaleString("pt-BR")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

function OverviewSections({ m, isMock }: { m: MissionDetail; isMock: boolean }) {
  return (
    <>

      {m.result && (
        <Card className="mt-6 border-emerald-400/20">
          <SectionTitle action={isMock ? <MockBadge /> : undefined}>Resultado final</SectionTitle>
          <div className="prose-result">{m.result}</div>
        </Card>
      )}

      <div className="mt-6 grid gap-6 xl:grid-cols-5">
        <Card className="xl:col-span-3">
          <SectionTitle>Plano e tarefas</SectionTitle>
          {m.planSummary && <p className="mb-4 rounded-xl bg-white/[0.03] p-3 text-sm text-slate-300">{m.planSummary}</p>}
          {m.tasks.length === 0 ? (
            <p className="text-sm text-slate-500">{m.status === "DRAFT" ? "Missão ainda não iniciada." : "Gerando plano..."}</p>
          ) : (
            <ul className="grid gap-3">
              {m.tasks.map((t) => (
                <li key={t.id} className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="rounded-md bg-white/[0.06] px-1.5 py-0.5 font-mono text-[11px] text-slate-400">{t.key}</span>
                      <span className="font-medium text-white">{t.title}</span>
                    </div>
                    <TaskStatusBadge status={t.status} />
                  </div>
                  <p className="mt-2 text-sm text-slate-400">{t.description}</p>
                  <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-500">
                    <span className="flex items-center gap-1.5">
                      <Avatar name={t.assignee.name} color={t.assignee.avatarColor} size={18} />
                      {t.assignee.name}
                    </span>
                    {t.reviewer && <span>revisão: {t.reviewer.name}</span>}
                    {t.toolSlug && <Badge>{t.toolSlug}</Badge>}
                    <span>
                      depende de: {t.dependsOn.length ? t.dependsOn.map((d) => d.dependsOn.key).join(", ") : "—"}
                    </span>
                    <span>tentativas {t.attempts}/{t.maxAttempts}</span>
                  </div>
                  <div className="mt-2 text-xs text-slate-500">
                    <span className="text-slate-400">Critério de aceite:</span> {t.acceptanceCriteria}
                  </div>
                  {t.reviewNotes && t.status !== "DONE" && (
                    <div className="mt-2 rounded-lg bg-rose-500/[0.07] px-3 py-2 text-xs text-rose-200">{t.reviewNotes}</div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="xl:col-span-2">
          <SectionTitle>Linha do tempo</SectionTitle>
          <ol className="relative grid gap-4 border-l border-white/[0.08] pl-4">
            {m.events.map((e) => (
              <li key={e.id} className="relative">
                <span className="absolute -left-[21px] top-1.5 h-2 w-2 rounded-full bg-gradient-to-br from-cyan-400 to-violet-400" />
                <div className="text-[11px] tabular-nums text-slate-500">{timeOnly(e.createdAt)}</div>
                <div className="text-sm text-slate-300">{e.summary}</div>
              </li>
            ))}
          </ol>
        </Card>
      </div>

      <div className="mt-6 grid gap-6 xl:grid-cols-5">
        <Card className="xl:col-span-3">
          <SectionTitle>Mensagens entre agentes</SectionTitle>
          <ul className="grid max-h-[640px] gap-3 overflow-y-auto pr-1">
            {m.messages.map((msg) => (
              <li key={msg.id} className="flex gap-3">
                {msg.fromAgent ? (
                  <Avatar name={msg.fromAgent.name} color={msg.fromAgent.avatarColor} size={30} />
                ) : (
                  <div className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-xl bg-white/[0.06] text-xs text-slate-400">⚙</div>
                )}
                <div className="min-w-0 flex-1 rounded-xl bg-white/[0.03] px-3 py-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-semibold text-white">{msg.fromAgent?.name ?? "Sistema"}</span>
                    {msg.toAgent && <span className="text-slate-500">→ {msg.toAgent.name}</span>}
                    <Badge>{messageKindLabel[msg.kind]}</Badge>
                    <span className="ml-auto tabular-nums text-slate-600">{timeOnly(msg.createdAt)}</span>
                  </div>
                  <div className="prose-result mt-1 text-[13px]">{msg.content}</div>
                </div>
              </li>
            ))}
            {m.messages.length === 0 && <li className="text-sm text-slate-500">Sem mensagens ainda.</li>}
          </ul>
        </Card>

        <Card className="xl:col-span-2">
          <SectionTitle>Execuções e custos</SectionTitle>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-slate-500">
                <tr>
                  <th className="pb-2 font-medium">Agente</th>
                  <th className="pb-2 font-medium">Tipo</th>
                  <th className="pb-2 font-medium">Status</th>
                  <th className="pb-2 text-right font-medium">Tokens</th>
                  <th className="pb-2 text-right font-medium">Custo</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.04] text-slate-300">
                {m.runs.map((r) => (
                  <tr key={r.id}>
                    <td className="py-1.5">{r.agent.name}</td>
                    <td className="py-1.5">
                      {r.kind.toLowerCase()} #{r.attempt}
                    </td>
                    <td className={`py-1.5 ${r.status === "SUCCESS" ? "text-emerald-300" : "text-rose-300"}`}>{r.status.toLowerCase()}</td>
                    <td className="py-1.5 text-right tabular-nums">{(r.inputTokens + r.outputTokens).toLocaleString("pt-BR")}</td>
                    <td className="py-1.5 text-right tabular-nums">{money(r.costUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {m.runs.length === 0 && <p className="text-sm text-slate-500">Nenhuma execução ainda.</p>}
          </div>
          {m.approvals.some((a) => a.status !== "PENDING") && (
            <>
              <div className="label mb-2 mt-6">Decisões tomadas</div>
              <ul className="grid gap-2 text-xs">
                {m.approvals
                  .filter((a) => a.status !== "PENDING")
                  .map((a) => (
                    <li key={a.id} className="flex justify-between gap-2 text-slate-400">
                      <span className="truncate">{a.title}</span>
                      <span className={a.status === "APPROVED" ? "text-emerald-300" : "text-rose-300"}>{approvalStatusLabel[a.status]}</span>
                    </li>
                  ))}
              </ul>
            </>
          )}
        </Card>
      </div>
    </>
  );
}
