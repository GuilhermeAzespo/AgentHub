import Link from "next/link";
import { requireUser } from "@/auth/guard";
import { prisma } from "@/persistence/db";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Badge, Card, PageHeader, SectionTitle, Stat, dateTime } from "@/components/ui";
import { canSeeWorkspace, listWorkers, workerConfig } from "@/cluster/queue";
import { hostName } from "@/cluster/identity";
import { hostOfRunner, stallMs } from "@/domain/lifecycle";

export const dynamic = "force-dynamic";

/** Divisão automática entre hosts: quem está vivo, quanto cabe e o que está na fila. */
export default async function WorkersPage() {
  await requireUser();
  const cfg = workerConfig();
  const staleAfter = stallMs();
  const [workers, queued, running] = await Promise.all([
    listWorkers(prisma).catch(() => []),
    prisma.mission.findMany({
      where: { queuedAt: { not: null }, status: { notIn: ["COMPLETED", "FAILED", "CANCELLED"] } },
      orderBy: { queuedAt: "asc" },
      take: 50,
      select: { id: true, title: true, status: true, queuedAt: true, waitReason: true, resumeAt: true, recoveries: true, workspace: { select: { id: true } } },
    }),
    prisma.mission.findMany({
      where: { status: { in: ["PLANNING", "RUNNING"] }, runnerId: { not: null } },
      orderBy: { heartbeatAt: "desc" },
      take: 50,
      select: { id: true, title: true, runnerId: true, heartbeatAt: true, stage: true },
    }),
  ]);
  const visible = new Map<string, boolean>();
  for (const q of queued) visible.set(q.id, await canSeeWorkspace(q.workspace?.id ?? null));
  const alive = workers.filter((w) => w.alive);
  const takers = alive.filter((w) => w.acceptsMissions);
  const capacity = takers.reduce((s, w) => s + w.capacity, 0);
  const busy = alive.reduce((s, w) => s + w.running, 0);
  const now = Date.now();

  return (
    <div className="space-y-6">
      <PageHeader
        title="Workers e fila"
        subtitle="Cada host do AgentHub com o worker ligado pega missões da fila comum, até a capacidade dele. Se um host cair, outro continua de onde parou."
        actions={<AutoRefresh active />}
      />

      <div className="grid gap-4 md:grid-cols-4">
        <Stat label="Hosts vivos" value={alive.length} hint={`${takers.length} rodando missões`} />
        <Stat label="Capacidade" value={capacity} hint="missões ao mesmo tempo, somando os hosts" accent="violet" />
        <Stat label="Rodando agora" value={busy} accent="emerald" />
        <Stat label="Na fila" value={queued.length} hint="esperando um worker livre" accent="amber" />
      </div>

      {takers.length === 0 && (
        <div className="rounded-xl border border-rose-400/30 bg-rose-500/[0.05] px-4 py-3 text-sm text-rose-200" role="status">
          <span className="font-semibold">Nenhum host está pegando missões.</span> As missões ficam na fila até um host com o worker ligado
          (MISSION_WORKER_ENABLED diferente de false) dar sinal.
        </div>
      )}

      <Card>
        <SectionTitle>Hosts</SectionTitle>
        {workers.length === 0 ? (
          <p className="mt-3 text-sm text-slate-400">Nenhum host deu sinal ainda. O sinal começa alguns segundos depois de o servidor subir.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-[11px] uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="py-2 pr-3">Host</th>
                  <th className="py-2 pr-3">Função</th>
                  <th className="py-2 pr-3">Ocupação</th>
                  <th className="py-2 pr-3">Último sinal</th>
                  <th className="py-2 pr-3">No ar desde</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {workers.map((w) => (
                  <tr key={w.id} className={w.alive ? "" : "opacity-50"}>
                    <td className="py-2 pr-3 text-white">
                      {w.host}
                      {w.self && <span className="ml-2 text-[11px] text-cyan-300">(este)</span>}
                    </td>
                    <td className="py-2 pr-3">
                      {!w.alive ? (
                        <Badge tone="border-slate-500/40 text-slate-400">sem sinal</Badge>
                      ) : w.acceptsMissions ? (
                        <Badge tone="border-emerald-400/40 text-emerald-300">missões</Badge>
                      ) : (
                        <Badge tone="border-slate-400/40 text-slate-300">só interface</Badge>
                      )}
                    </td>
                    <td className="py-2 pr-3 text-slate-300">{w.acceptsMissions ? `${w.running}/${w.capacity}` : "—"}</td>
                    <td className="py-2 pr-3 text-slate-400">{dateTime(w.heartbeatAt)}</td>
                    <td className="py-2 pr-3 text-slate-500">{dateTime(w.startedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card>
        <SectionTitle>Rodando agora</SectionTitle>
        {running.length === 0 ? (
          <p className="mt-3 text-sm text-slate-400">Nenhuma missão em execução.</p>
        ) : (
          <ul className="mt-3 space-y-2 text-sm">
            {running.map((m) => {
              const stale = !m.heartbeatAt || now - m.heartbeatAt.getTime() > staleAfter;
              return (
                <li key={m.id} className="flex flex-wrap items-center gap-2">
                  <Link href={`/missoes/${m.id}`} className="text-white hover:text-cyan-300">{m.title}</Link>
                  <span className="text-slate-500">em</span>
                  <span className="text-slate-300">{hostOfRunner(m.runnerId)}</span>
                  {stale ? <Badge tone="border-rose-400/50 text-rose-200">sem sinal: o watchdog põe de volta na fila</Badge> : m.stage && <span className="text-xs text-slate-500">· {m.stage}</span>}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Card>
        <SectionTitle>Fila</SectionTitle>
        {queued.length === 0 ? (
          <p className="mt-3 text-sm text-slate-400">Fila vazia.</p>
        ) : (
          <ul className="mt-3 space-y-3 text-sm">
            {queued.map((q) => (
              <li key={q.id}>
                <div className="flex flex-wrap items-center gap-2">
                  <Link href={`/missoes/${q.id}`} className="text-white hover:text-cyan-300">{q.title}</Link>
                  <span className="text-xs text-slate-500">na fila desde {dateTime(q.queuedAt)}</span>
                  {q.recoveries > 0 && <Badge tone="border-orange-400/50 text-orange-200">retomada automática {q.recoveries} de {cfg.maxRecoveries}</Badge>}
                  {q.resumeAt && q.resumeAt.getTime() > now && <Badge tone="border-sky-400/40 text-sky-200">espera a cota gratuita</Badge>}
                  {!visible.get(q.id) && <Badge tone="border-amber-400/50 text-amber-200">os arquivos não estão neste host</Badge>}
                </div>
                {q.waitReason && <div className="mt-1 text-xs text-slate-400">{q.waitReason}</div>}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <section className="card card-pad space-y-3 text-sm text-slate-300" aria-labelledby="workers-help">
        <h2 id="workers-help" className="font-display text-lg font-semibold text-white">Como a divisão funciona</h2>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            <b>Iniciar</b>, <b>Retomar</b> e as aprovações põem a missão na fila. O host que recebeu o clique roda na hora se tiver vaga;
            senão, outro host pega em poucos segundos.
          </li>
          <li>Nunca dois hosts na mesma missão: quem pega reivindica no banco, com o relógio do banco.</li>
          <li>
            Se um host parar de dar sinal por {Math.round(staleAfter / 60_000)} min, a missão volta para a fila e outro continua de onde parou
            (até {cfg.maxRecoveries} vez(es) por missão; depois disso ela pausa e espera você).
          </li>
          <li>
            Missão de código só vai para um host que enxerga os arquivos dela. Monte <b>o mesmo volume</b> em <code>WORKSPACE_ROOT</code> em
            todos os hosts para qualquer um pegar qualquer missão.
          </li>
          <li>Watchdog, agendador de segurança e fila de reanálise rodam em um host por vez (trava com prazo no banco).</li>
          <li>O limite do MCP e a espera por cota dos provedores valem para todos os hosts juntos.</li>
        </ul>
        <p className="text-xs text-slate-500">
          Este host: {hostName()} · worker {cfg.enabled ? `ligado (até ${cfg.concurrency} missões, fila a cada ${Math.round(cfg.pollMs / 1000)} s)` : "desligado (só interface)"}.
        </p>
      </section>
    </div>
  );
}
