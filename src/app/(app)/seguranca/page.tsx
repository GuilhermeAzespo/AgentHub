import Link from "next/link";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Badge, Card, Empty, PageHeader, SectionTitle, dateTime } from "@/components/ui";
import { FindingRow, ScanStatusBadge, SimBadge, Trend, scanKindLabel, scoreTone } from "@/components/security/bits";
import { AckAlert, RemoveTarget, RunSecurityNow, ScheduleEditor, TargetForm } from "@/components/security/SecurityActions";
import { listFindings, openSecurityAlerts, recentScans, securityOverview, securityOwners } from "@/security/queries";
import { describeSchedule, formatSP, FREQUENCY_LABEL, type Frequency } from "@/security/schedule";
import { SEVERITY_LABEL, STATUS_LABEL, type Severity } from "@/security/types";
import { getSecurityService } from "@/lib/runtime";
import { prisma } from "@/persistence/db";

export const dynamic = "force-dynamic";

type SP = Promise<{ projeto?: string; severidade?: string; status?: string; dono?: string }>;

export default async function SecurityPage({ searchParams }: { searchParams: SP }) {
  const q = await searchParams;
  // Garante as agendas padrão de cada projeto (diário/semanal/mensal) antes de mostrar.
  const sec = getSecurityService();
  for (const r of await prisma.repository.findMany({ select: { id: true } })) await sec.ensureSchedules(r.id);

  const [overview, alerts, findings, owners, scans] = await Promise.all([
    securityOverview(),
    openSecurityAlerts(),
    listFindings({ repo: q.projeto, severity: q.severidade, status: q.status, owner: q.dono }),
    securityOwners(),
    recentScans(),
  ]);
  const running = scans.some((s) => s.status === "RUNNING");
  const simulated = overview.some((o) => o.simulated);

  return (
    <>
      <PageHeader
        title="Segurança"
        subtitle="Rex (Red Team) ataca e prova; Bia (Blue Team) faz a triagem, define a correção e valida o reteste. Achado crítico ou alto aberto bloqueia merge, entrega e deploy."
        actions={<AutoRefresh active={running} />}
      />

      {simulated && (
        <div className="mb-6 rounded-xl border border-amber-400/30 bg-amber-400/[0.06] px-4 py-2.5 text-xs text-amber-200">
          <strong>Dados de simulação:</strong> parte destes resultados vem do MockProvider e de ferramentas simuladas (marcados como SIMULAÇÃO). Nenhum teste real foi feito neles.
        </div>
      )}

      {alerts.length > 0 && (
        <Card className="mb-6 border-rose-400/30 bg-rose-500/[0.04]">
          <SectionTitle action={<AckAlert id="all" label="Marcar todos como vistos" />}>Avisos de segurança ({alerts.length})</SectionTitle>
          <ul className="grid gap-2">
            {alerts.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-white/[0.06] bg-navy-950/40 px-3 py-2 text-sm">
                {a.severity && <Badge tone={a.severity === "CRITICAL" ? "border-rose-500/60 text-rose-200" : "border-orange-400/50 text-orange-200"}>{SEVERITY_LABEL[a.severity as Severity]}</Badge>}
                <span className="min-w-0 flex-1">
                  <span className="block text-slate-100">{a.title}</span>
                  <span className="block text-xs text-slate-400">{a.body}</span>
                </span>
                <span className="text-xs text-slate-500">{dateTime(a.createdAt)}</span>
                {a.findingId && (
                  <Link className="text-xs text-cyan-300 hover:underline" href={`/seguranca/achados/${a.findingId}`}>
                    ver achado
                  </Link>
                )}
                {!a.findingId && a.scanId && (
                  <Link className="text-xs text-cyan-300 hover:underline" href={`/seguranca/varreduras/${a.scanId}`}>
                    ver execução
                  </Link>
                )}
                <AckAlert id={a.id} />
              </li>
            ))}
          </ul>
        </Card>
      )}

      {overview.length === 0 ? (
        <Empty href="/repositorios" cta="Conectar repositório">
          Nenhum projeto ainda. Os testes de segurança rodam por projeto: conecte um repositório ou crie um projeto novo.
        </Empty>
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          {overview.map((o) => (
            <Card key={o.repo.id} className={o.blocking ? "border-rose-400/30" : ""}>
              <div className="flex flex-wrap items-start gap-4">
                <div>
                  <div className="label">Projeto</div>
                  <div className="mt-1 font-display text-lg font-semibold text-white">{o.repo.name}</div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    {o.blocking ? <Badge tone="border-rose-400/50 text-rose-200">bloqueado: {o.blocking} crítico/alto</Badge> : <Badge tone="border-emerald-400/40 text-emerald-300">sem bloqueio</Badge>}
                    {o.accepted > 0 && <Badge tone="border-amber-400/40 text-amber-200">{o.accepted} risco(s) aceito(s)</Badge>}
                    {o.simulated && <SimBadge />}
                  </div>
                </div>
                <div className="ml-auto text-right">
                  <div className="label">Score</div>
                  <div className={`mt-1 font-display text-4xl font-bold ${scoreTone(o.score)}`}>{o.score}</div>
                </div>
              </div>
              <div className="mt-4 grid grid-cols-4 gap-2 text-center">
                {(["CRITICAL", "HIGH", "MEDIUM", "LOW"] as Severity[]).map((s) => (
                  <Link
                    key={s}
                    href={`/seguranca?projeto=${o.repo.id}&severidade=${s}#achados`}
                    className="rounded-xl border border-white/[0.06] bg-white/[0.02] py-2 transition hover:bg-white/[0.05]"
                  >
                    <div className={`font-display text-xl font-bold ${o.open[s] ? (s === "CRITICAL" || s === "HIGH" ? "text-rose-300" : "text-amber-200") : "text-slate-500"}`}>{o.open[s]}</div>
                    <div className="text-[10px] uppercase tracking-wider text-slate-500">{SEVERITY_LABEL[s]}</div>
                  </Link>
                ))}
              </div>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                <span>
                  Tendência <Trend points={o.trend} />
                </span>
                <span>
                  Última execução:{" "}
                  {o.lastScan ? (
                    <Link className="text-cyan-300 hover:underline" href={`/seguranca/varreduras/${o.lastScan.id}`}>
                      {scanKindLabel(o.lastScan.kind)} · {formatSP(o.lastScan.startedAt)}
                    </Link>
                  ) : (
                    "nenhuma"
                  )}
                </span>
              </div>

              <div className="label mb-2 mt-5">Testes regulares (horário de Brasília)</div>
              <ul className="grid gap-2">
                {o.schedules.map((s) => (
                  <li key={s.id} className="rounded-xl border border-white/[0.06] px-3 py-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`h-2 w-2 rounded-full ${s.enabled ? "bg-emerald-400" : "bg-slate-600"}`} aria-hidden />
                      <span className="text-slate-200">{FREQUENCY_LABEL[s.frequency as Frequency]}</span>
                      <span className="ml-auto text-slate-500">
                        {s.enabled ? `${describeSchedule({ ...s, frequency: s.frequency as Frequency })} · próxima ${formatSP(s.nextRunAt)}` : "desligado"}
                      </span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-slate-500">
                      {s.lastRunAt && (
                        <span>
                          última {formatSP(s.lastRunAt)} {s.lastStatus && <ScanStatusBadge s={s.lastStatus} />}
                        </span>
                      )}
                      <span className="ml-auto">
                        <ScheduleEditor s={{ id: s.id, frequency: s.frequency as Frequency, enabled: s.enabled, hour: s.hour, minute: s.minute, weekday: s.weekday, monthDay: s.monthDay }} />
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-[11px] text-slate-500">Por entrega/PR: o portão completo roda sempre. Por release: checagem final depois do merge.</p>

              <div className="label mb-2 mt-5">Alvos autorizados para teste dinâmico (DAST)</div>
              {o.targets.length === 0 ? (
                <p className="mb-2 text-xs text-slate-500">Nenhum alvo: o teste dinâmico semanal fica pulado. Só URLs desta lista são testadas, nunca sites de terceiros.</p>
              ) : (
                <ul className="mb-2 grid gap-1 text-xs">
                  {o.targets.map((t) => (
                    <li key={t.id} className="flex items-center gap-2">
                      <code className="text-slate-200">{t.url}</code>
                      {t.label && <span className="text-slate-500">{t.label}</span>}
                      <span className="ml-auto">
                        <RemoveTarget id={t.id} />
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <TargetForm repositoryId={o.repo.id} />

              <div className="mt-5 flex flex-wrap gap-2 border-t border-white/[0.06] pt-4">
                <RunSecurityNow repositoryId={o.repo.id} />
                <RunSecurityNow repositoryId={o.repo.id} release compact />
              </div>
            </Card>
          ))}
        </div>
      )}

      <Card className="mt-6">
        <div id="achados" className="scroll-mt-6" />
        <SectionTitle>Achados</SectionTitle>
        <form method="get" className="mb-4 flex flex-wrap items-end gap-2 text-xs">
          <label className="grid gap-1 text-slate-400">
            Projeto
            <select name="projeto" defaultValue={q.projeto ?? ""} className="input !w-auto !py-1.5">
              <option value="">todos</option>
              {overview.map((o) => (
                <option key={o.repo.id} value={o.repo.id}>
                  {o.repo.name}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1 text-slate-400">
            Severidade
            <select name="severidade" defaultValue={q.severidade ?? ""} className="input !w-auto !py-1.5">
              <option value="">todas</option>
              {(["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"] as Severity[]).map((s) => (
                <option key={s} value={s}>
                  {SEVERITY_LABEL[s]}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1 text-slate-400">
            Status
            <select name="status" defaultValue={q.status ?? "ativos"} className="input !w-auto !py-1.5">
              <option value="ativos">em aberto (inclui risco aceito)</option>
              <option value="todos">todos</option>
              {Object.entries(STATUS_LABEL).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1 text-slate-400">
            Responsável
            <select name="dono" defaultValue={q.dono ?? ""} className="input !w-auto !py-1.5">
              <option value="">todos</option>
              {owners.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>
          <button className="btn-ghost !py-1.5">Filtrar</button>
          <Link href="/seguranca#achados" className="text-slate-500 hover:text-slate-300">
            limpar
          </Link>
        </form>
        {findings.length === 0 ? (
          <p className="text-sm text-slate-500">Nenhum achado com estes filtros.</p>
        ) : (
          <ul className="grid gap-2">
            {findings.map((f) => (
              <FindingRow key={f.id} f={f} />
            ))}
          </ul>
        )}
      </Card>

      <Card className="mt-6">
        <SectionTitle>Histórico de execuções</SectionTitle>
        {scans.length === 0 ? (
          <p className="text-sm text-slate-500">Nenhuma execução ainda. Use “Rodar testes de segurança agora” ou aguarde o próximo teste agendado.</p>
        ) : (
          <ul className="divide-y divide-white/[0.05] text-sm">
            {scans.map((s) => (
              <li key={s.id}>
                <Link href={`/seguranca/varreduras/${s.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-2 py-2.5 transition hover:bg-white/[0.03]">
                  <ScanStatusBadge s={s.status} />
                  <span className="text-slate-200">{scanKindLabel(s.kind)}</span>
                  <span className="text-xs text-slate-500">{s.trigger}</span>
                  <span className="min-w-0 flex-1 truncate text-xs text-slate-400">
                    {s.repository?.name}
                    {s.mission ? ` · ${s.mission.title}` : ""}
                  </span>
                  {s.isSimulated && <SimBadge />}
                  <span className="text-xs tabular-nums text-slate-500">{formatSP(s.startedAt)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
