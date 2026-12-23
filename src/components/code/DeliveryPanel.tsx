import Link from "next/link";
import { getDelivery } from "@/lib/queries";
import { getCodeDelivery } from "@/lib/runtime";
import { splitPatch } from "@/code/diff";
import { execEnabled } from "@/code/delivery";
import { languageOf } from "@/code/paths";
import { Avatar, Badge, Card, MockBadge, SectionTitle, dateTime, money } from "@/components/ui";
import { deliveryStatusLabel, deliveryStatusTone, prStatusLabel, testStatusLabel } from "@/domain/labels";
import { DiffViewer, type DiffFile } from "./DiffViewer";
import { FileTree } from "./FileTree";
import { DeliveryDecision, PullRequestActions } from "./DeliveryActions";
import { deliverySecurity } from "@/security/queries";
import { isBlockingSeverity, type ToolRun } from "@/security/types";
import { FindingRow, ScanStatusBadge, SimBadge, ToolTable, scanKindLabel } from "@/components/security/bits";
import { RunSecurityNow } from "@/components/security/SecurityActions";

export const DELIVERY_PARTS = [
  { key: "resumo", label: "Resumo" },
  { key: "arquivos", label: "Arquivos e diff" },
  { key: "codigo", label: "Código" },
  { key: "commits", label: "Commits" },
  { key: "testes", label: "Testes e build" },
  { key: "preview", label: "Preview" },
  { key: "artefatos", label: "Artefatos" },
  { key: "pr", label: "Pull request" },
  { key: "seguranca", label: "Segurança" },
] as const;

type Part = (typeof DELIVERY_PARTS)[number]["key"];

interface MissionLite {
  id: string;
  title: string;
  objective: string;
  result: string | null;
  totalCostUsd: number;
  status: string;
  tasks: { assignee: { id: string; name: string; avatarColor: string } }[];
  approvals: { id: string; kind: string; status: string; payload: unknown; decisionNote: string | null; decidedAt: Date | null }[];
}

export async function DeliveryPanel({ mission, part, commitId }: { mission: MissionLite; part: string; commitId?: string }) {
  const d = await getDelivery(mission.id);
  if (!d) return null;
  const active: Part = (DELIVERY_PARTS.some((p) => p.key === part) ? part : "resumo") as Part;
  const href = (p: string, extra = "") => `/missoes/${mission.id}?aba=entrega&parte=${p}${extra}`;
  const additions = d.changes.reduce((s, c) => s + c.additions, 0);
  const deletions = d.changes.reduce((s, c) => s + c.deletions, 0);
  const lastRound = d.testRuns[0]?.round ?? 0;
  const lastRuns = d.testRuns.filter((t) => t.round === lastRound);
  const failing = lastRuns.filter((t) => t.status === "FAILED" || t.status === "TIMEOUT");
  const security = await deliverySecurity(d.id);
  const counts: Partial<Record<Part, string>> = {
    arquivos: String(d.changes.length),
    commits: String(d.commits.length),
    testes: lastRuns.length ? (failing.length ? `${failing.length}✗` : "✓") : "",
    seguranca: security.scans.length ? (security.blocking ? `${security.blocking}✗` : "✓") : "",
  };

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <Badge tone={deliveryStatusTone[d.status]}>{deliveryStatusLabel[d.status]}</Badge>
        <span className="font-mono text-xs text-slate-300">
          {d.branch} <span className="text-slate-600">←</span> {d.baseBranch}
        </span>
        <span className="text-xs text-slate-500">{d.repository.kind === "GITHUB" ? d.repository.name : `Projeto: ${d.repository.name}`}</span>
        {d.isSimulated && <MockBadge />}
        <span className="ml-auto text-xs text-slate-500">
          {d.changes.length} arquivo(s) · <span className="text-emerald-300">+{additions}</span> <span className="text-rose-300">−{deletions}</span>
        </span>
      </div>

      {d.remoteError && (
        <div className="rounded-xl border border-amber-400/30 bg-amber-400/[0.06] px-4 py-2.5 text-xs text-amber-200">{d.remoteError}</div>
      )}

      <nav className="flex gap-1 overflow-x-auto border-b border-white/[0.06]" aria-label="Partes da entrega">
        {DELIVERY_PARTS.map((p) => (
          <Link
            key={p.key}
            href={href(p.key)}
            scroll={false}
            aria-current={active === p.key ? "page" : undefined}
            className={`-mb-px flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2 text-[13px] transition ${
              active === p.key ? "border-cyan-400 text-white" : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            {p.label}
            {counts[p.key] && (
              <span className={`rounded-full px-1.5 text-[10px] ${counts[p.key]!.includes("✗") ? "bg-rose-400/15 text-rose-300" : "bg-white/[0.06] text-slate-400"}`}>
                {counts[p.key]}
              </span>
            )}
          </Link>
        ))}
      </nav>

      {active === "resumo" && <Summary mission={mission} d={d} lastRuns={lastRuns} securityBlocking={security.blocking} />}
      {active === "arquivos" && (
        <Card>
          <DiffViewer files={d.changes.map(toDiffFile)} emptyText="Nenhum arquivo alterado ainda: os agentes ainda não entregaram código." />
        </Card>
      )}
      {active === "codigo" && (
        <Card>
          <FileTree
            workspaceId={d.id}
            paths={await getCodeDelivery().tree(d.id).catch(() => [])}
            changed={Object.fromEntries(d.changes.map((c) => [c.path, c.type]))}
          />
        </Card>
      )}
      {active === "commits" && <Commits d={d} commitId={commitId} href={href} />}
      {active === "testes" && <Tests d={d} />}
      {active === "preview" && <Preview d={d} />}
      {active === "artefatos" && <Artifacts d={d} mission={mission} securityBlocking={security.blocking} />}
      {active === "pr" && <PullRequestView d={d} securityBlocked={security.blocking > 0} />}
      {active === "seguranca" && <SecurityTab d={d} s={security} />}
    </div>
  );
}

function SecurityTab({ d, s }: { d: D; s: Awaited<ReturnType<typeof deliverySecurity>> }) {
  const last = s.scans[0];
  const tools = (last && Array.isArray(last.tools) ? last.tools : []) as unknown as ToolRun[];
  const scheduled = s.findings.filter((f) => !isBlockingSeverity(f.severity) && ["OPEN", "IN_FIX", "AWAITING_RETEST"].includes(f.effective));
  return (
    <div className="grid gap-4">
      <Card className={s.blocking ? "border-rose-400/40 bg-rose-500/[0.04]" : last ? "border-emerald-400/25" : ""}>
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Portão de segurança (Rex + Bia)</div>
            <p className="mt-1 text-sm text-slate-200">
              {!last
                ? "O portão roda depois que a Vera aprova o código: varreduras automáticas, ataque do Rex no ambiente isolado e triagem da Bia."
                : s.blocking
                  ? `Entrega BLOQUEADA: ${s.blocking} achado(s) crítico/alto aberto(s). Libera com correção + reteste, ou com aceite de risco registrado (justificativa e validade).`
                  : "Sem achado crítico/alto aberto: a entrega pode seguir."}
            </p>
            {scheduled.length > 0 && (
              <p className="mt-1 text-xs text-amber-200">{scheduled.length} achado(s) médio/baixo seguem com tarefa e prazo de correção (listados abaixo).</p>
            )}
          </div>
          <RunSecurityNow workspaceId={d.id} compact />
        </div>
        {last && (
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-slate-400">
            Última execução: <ScanStatusBadge s={last.status} ai={last.aiStatus} />
            <Link className="text-cyan-300 hover:underline" href={`/seguranca/varreduras/${last.id}`}>
              {scanKindLabel(last.kind)}
              {last.round > 1 ? ` (rodada ${last.round})` : ""} · {dateTime(last.startedAt)}
            </Link>
            {last.isSimulated && <SimBadge />}
            <a className="ml-auto text-cyan-300 hover:underline" href={`/api/security/scans/${last.id}/report.md`}>
              relatório .md
            </a>
            {last.status !== "RUNNING" && (
              <a className="text-cyan-300 hover:underline" href={`/api/security/scans/${last.id}/report.pdf`}>
                Baixar relatório em PDF
              </a>
            )}
          </div>
        )}
      </Card>
      {last?.summary && (
        <Card>
          <SectionTitle>Relatório de segurança</SectionTitle>
          <p className="whitespace-pre-wrap text-sm text-slate-300">{last.summary}</p>
        </Card>
      )}
      <Card>
        <SectionTitle>Achados desta entrega ({s.findings.length})</SectionTitle>
        {s.findings.length === 0 ? (
          <p className="text-sm text-slate-500">Nenhum achado registrado.</p>
        ) : (
          <ul className="grid gap-2">
            {s.findings.map((f) => (
              <FindingRow key={f.id} f={f} />
            ))}
          </ul>
        )}
      </Card>
      {tools.length > 0 && (
        <Card>
          <SectionTitle>Ferramentas da última execução</SectionTitle>
          <ToolTable tools={tools} />
        </Card>
      )}
      {s.scans.length > 1 && (
        <Card>
          <SectionTitle>Rodadas do portão</SectionTitle>
          <ul className="divide-y divide-white/[0.05] text-sm">
            {s.scans.map((x) => (
              <li key={x.id}>
                <Link href={`/seguranca/varreduras/${x.id}`} className="flex flex-wrap items-center gap-3 rounded-lg px-2 py-2 hover:bg-white/[0.03]">
                  <ScanStatusBadge s={x.status} ai={x.aiStatus} />
                  <span className="text-slate-200">
                    {scanKindLabel(x.kind)}
                    {x.round > 1 ? ` · rodada ${x.round}` : ""}
                  </span>
                  <span className="ml-auto text-xs text-slate-500">{dateTime(x.startedAt)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

type D = NonNullable<Awaited<ReturnType<typeof getDelivery>>>;

function toDiffFile(c: D["changes"][number]): DiffFile {
  return {
    path: c.path,
    type: c.type,
    additions: c.additions,
    deletions: c.deletions,
    diff: c.diff,
    language: c.language,
    author: c.authorAgent ? { name: c.authorAgent.name, color: c.authorAgent.avatarColor } : null,
  };
}

function securityBlockText(n: number) {
  return n
    ? `Bloqueada pelo portão de segurança: ${n} achado(s) crítico/alto aberto(s). Libera com correção + reteste do Rex, ou com aceite de risco registrado (justificativa e validade) na aba Segurança.`
    : null;
}

function Summary({ mission, d, lastRuns, securityBlocking }: { mission: MissionLite; d: D; lastRuns: D["testRuns"]; securityBlocking: number }) {
  const pending = mission.approvals.find((a) => a.kind === "MERGE" && a.status === "PENDING");
  const payload = (pending?.payload ?? {}) as { testsPassing?: boolean; blocked?: string | null };
  const blocked = payload.blocked ?? securityBlockText(securityBlocking);
  const agents = new Map<string, { name: string; color: string }>();
  for (const t of mission.tasks) agents.set(t.assignee.id, { name: t.assignee.name, color: t.assignee.avatarColor });
  for (const r of d.reviews) if (r.reviewer) agents.set(r.reviewer.id, { name: r.reviewer.name, color: r.reviewer.avatarColor });
  const review = d.reviews[0];
  const mergeLabel =
    d.repository.kind === "GITHUB" && !d.remoteError ? "Aprovar e mesclar" : d.repository.kind === "NEW_PROJECT" ? "Aprovar e incorporar ao projeto" : "Aprovar entrega";

  return (
    <div className="grid gap-4 xl:grid-cols-5">
      <div className="grid content-start gap-4 xl:col-span-3">
        {pending && (
          <Card className="border-amber-400/30 bg-amber-400/[0.04]">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-300">Aguardando sua decisão</div>
            <p className="mt-1 mb-4 text-sm text-slate-300">
              Nada é mesclado sem você. {payload.testsPassing ? "Testes e build passaram." : "Os testes não passaram ou não rodaram."}
            </p>
            <DeliveryDecision workspaceId={d.id} testsPassing={!!payload.testsPassing} blocked={blocked} mergeLabel={mergeLabel} />
            {securityBlocking > 0 && (
              <Link href={`/missoes/${mission.id}?aba=entrega&parte=seguranca`} className="mt-3 inline-block text-xs text-cyan-300 hover:underline">
                Ver achados de segurança →
              </Link>
            )}
          </Card>
        )}
        {!pending && d.decidedAt && (
          <Card className={d.status === "MERGED" ? "border-emerald-400/25" : d.status === "REJECTED" ? "border-rose-400/25" : ""}>
            <div className="text-sm text-slate-300">
              <strong className="text-white">{d.status === "MERGED" ? "Aprovada" : d.status === "REJECTED" ? "Rejeitada" : "Ajustes pedidos"}</strong> por{" "}
              {d.decidedBy} em {dateTime(d.decidedAt)}.
            </div>
            {d.decisionNote && <p className="mt-1 text-sm text-slate-400">{d.decisionNote}</p>}
          </Card>
        )}
        <Card>
          <SectionTitle>O que foi pedido</SectionTitle>
          <p className="text-sm text-slate-300">{mission.objective}</p>
          <div className="label mb-2 mt-5">O que foi feito</div>
          {mission.result ? (
            <div className="prose-result max-h-72 overflow-auto text-[13px]">{mission.result}</div>
          ) : (
            <p className="text-sm text-slate-500">A equipe ainda está trabalhando. O resumo do Atlas aparece aqui quando a Vera aprovar o código.</p>
          )}
        </Card>
        {review && (
          <Card className={review.verdict === "APPROVED" ? "border-emerald-400/20" : "border-rose-400/25"}>
            <SectionTitle action={<span className="text-xs text-slate-500">rodada {review.round}</span>}>
              Parecer da {review.reviewer?.name ?? "revisora"}: {review.verdict === "APPROVED" ? "aprovado" : "ajustes pedidos"}
            </SectionTitle>
            <p className="text-sm text-slate-300">{review.summary}</p>
            <div className="mt-4 grid gap-4 sm:grid-cols-3">
              <ReviewList title="Pontos aprovados" items={review.approvedPoints} tone="text-emerald-300" icon="✓" />
              <ReviewList title="Riscos" items={review.risks} tone="text-amber-300" icon="!" />
              <ReviewList title="Ajustes pedidos" items={review.requestedChanges} tone="text-rose-300" icon="→" />
            </div>
          </Card>
        )}
      </div>
      <div className="grid content-start gap-4 xl:col-span-2">
        <Card>
          <dl className="grid grid-cols-2 gap-4 text-sm">
            <Item label="Arquivos">{d.changes.length}</Item>
            <Item label="Commits">{d.commits.length}</Item>
            <Item label="Testes">
              {lastRuns.length === 0 ? (
                <span className="text-slate-500">—</span>
              ) : (
                <span className="flex flex-wrap gap-x-2">
                  {lastRuns.map((t) => (
                    <span key={t.id} className={testStatusLabel[t.status].tone} title={`${t.command}: ${testStatusLabel[t.status].label}`}>
                      {testStatusLabel[t.status].icon} {t.kind}
                    </span>
                  ))}
                </span>
              )}
            </Item>
            <Item label="Pull request">{d.pullRequest ? (d.pullRequest.number ? `#${d.pullRequest.number} ${prStatusLabel[d.pullRequest.status].toLowerCase()}` : prStatusLabel[d.pullRequest.status]) : "—"}</Item>
            <Item label={`Custo da missão${d.isSimulated ? " (simulado)" : ""}`}>{money(mission.totalCostUsd)}</Item>
            <Item label="Preview">{d.previewEntry ? "disponível" : "sem preview"}</Item>
          </dl>
        </Card>
        <Card>
          <div className="label mb-3">Agentes envolvidos</div>
          <ul className="flex flex-wrap gap-2">
            {[...agents.values()].map((a) => (
              <li key={a.name} className="flex items-center gap-1.5 rounded-lg bg-white/[0.03] px-2 py-1 text-xs text-slate-300">
                <Avatar name={a.name} color={a.color} size={18} />
                {a.name}
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
  );
}

function ReviewList({ title, items, tone, icon }: { title: string; items: string[]; tone: string; icon: string }) {
  return (
    <div>
      <div className="label mb-2">{title}</div>
      {items.length === 0 ? (
        <p className="text-xs text-slate-600">—</p>
      ) : (
        <ul className="grid gap-1.5 text-xs text-slate-300">
          {items.map((i, n) => (
            <li key={n} className="flex gap-1.5">
              <span className={tone} aria-hidden>
                {icon}
              </span>
              {i}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-[11px] uppercase tracking-wider text-slate-500">{label}</dt>
      <dd className="mt-1 text-white">{children}</dd>
    </div>
  );
}

function Commits({ d, commitId, href }: { d: D; commitId?: string; href: (p: string, extra?: string) => string }) {
  const selected = d.commits.find((c) => c.id === commitId);
  return (
    <div className="grid gap-4">
      <Card>
        {d.commits.length === 0 ? (
          <p className="text-sm text-slate-500">Nenhum commit ainda.</p>
        ) : (
          <ul className="divide-y divide-white/[0.05]">
            {d.commits.map((c) => (
              <li key={c.id}>
                <Link
                  href={href("commits", `&commit=${c.id}`)}
                  scroll={false}
                  className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-2 py-2.5 text-sm transition hover:bg-white/[0.03] ${c.id === commitId ? "bg-cyan-400/[0.06]" : ""}`}
                >
                  <code className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[11px] text-cyan-300">{c.sha.slice(0, 7)}</code>
                  <span className="min-w-0 flex-1 truncate text-slate-200">{c.message}</span>
                  {c.authorAgent && (
                    <span className="flex items-center gap-1 text-xs text-slate-400">
                      <Avatar name={c.authorAgent.name} color={c.authorAgent.avatarColor} size={16} />
                      {c.authorAgent.name}
                    </span>
                  )}
                  <span className="text-xs tabular-nums">
                    <span className="text-emerald-300">+{c.additions}</span> <span className="text-rose-300">−{c.deletions}</span>
                  </span>
                  <span className="text-xs tabular-nums text-slate-500">{dateTime(c.createdAt)}</span>
                  {c.remoteSha && <Badge tone="border-white/15 text-slate-400">GitHub</Badge>}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {selected && (
        <Card>
          <SectionTitle>
            Diff do commit <code className="text-cyan-300">{selected.sha.slice(0, 7)}</code>
          </SectionTitle>
          <DiffViewer
            files={splitPatch(selected.patch).map((f) => ({
              path: f.path,
              type: f.type,
              additions: f.additions,
              deletions: f.deletions,
              diff: f.unified,
              language: languageOf(f.path),
              author: selected.authorAgent ? { name: selected.authorAgent.name, color: selected.authorAgent.avatarColor } : null,
            }))}
          />
        </Card>
      )}
    </div>
  );
}

function Tests({ d }: { d: D }) {
  const rounds = [...new Set(d.testRuns.map((t) => t.round))];
  return (
    <div className="grid gap-4">
      {!execEnabled() && !d.isSimulated && (
        <div className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-2.5 text-xs text-slate-400">
          A execução real de comandos está desligada neste servidor (<code>WORKSPACE_EXEC_ENABLED=false</code>): os comandos aparecem como “não executado”.
        </div>
      )}
      {d.repository.commands.length === 0 && (
        <div className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-2.5 text-xs text-slate-400">
          Nenhum comando de teste/build cadastrado para este repositório. Cadastre em <Link className="text-cyan-300 hover:underline" href="/repositorios">Repositórios</Link>.
        </div>
      )}
      {rounds.length === 0 && <Card><p className="text-sm text-slate-500">Os testes rodam quando a Vera começa a revisão de código.</p></Card>}
      {rounds.map((round, i) => (
        <Card key={round}>
          <SectionTitle action={i === 0 ? <Badge>mais recente</Badge> : undefined}>Revisão {round}</SectionTitle>
          <ul className="grid gap-3">
            {d.testRuns
              .filter((t) => t.round === round)
              .map((t) => {
                const s = testStatusLabel[t.status];
                const bad = t.status === "FAILED" || t.status === "TIMEOUT";
                return (
                  <li key={t.id} className={`rounded-xl border p-3 ${bad ? "border-rose-400/40 bg-rose-500/[0.06]" : "border-white/[0.06] bg-white/[0.02]"}`}>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                      <span className={`font-semibold ${s.tone}`}>
                        {s.icon} {s.label}
                      </span>
                      <code className="text-slate-200">{t.command}</code>
                      <Badge>{t.kind}</Badge>
                      {t.isSimulated && <MockBadge />}
                      <span className="ml-auto text-xs tabular-nums text-slate-500">{(t.durationMs / 1000).toFixed(1)} s</span>
                    </div>
                    <pre className="mt-2 whitespace-pre-wrap font-mono text-[11px] text-slate-400">{t.summary}</pre>
                    <details className="mt-2">
                      <summary className="cursor-pointer text-xs text-cyan-300">Ver log completo</summary>
                      <pre className="mt-2 max-h-80 overflow-auto rounded-lg bg-navy-950/80 p-3 font-mono text-[11px] leading-relaxed text-slate-300">
                        {t.log.slice(0, 20_000)}
                      </pre>
                      {t.log.length > 20_000 && (
                        <a className="mt-1 inline-block text-xs text-cyan-300 hover:underline" href={`/api/deliveries/${d.id}/tests/${t.id}`} target="_blank" rel="noreferrer">
                          Abrir log inteiro
                        </a>
                      )}
                    </details>
                  </li>
                );
              })}
          </ul>
        </Card>
      ))}
    </div>
  );
}

function Preview({ d }: { d: D }) {
  if (!d.previewEntry) {
    return (
      <Card>
        <p className="text-sm text-slate-300">Esta entrega não tem preview.</p>
        <p className="mt-1 text-xs text-slate-500">
          O preview aparece quando o projeto tem uma página estática (index.html na raiz, em public/ ou em dist/). Para código sem interface,
          revise pelo diff e pelos testes.
        </p>
      </Card>
    );
  }
  const src = `/api/preview/${d.previewKey}/${d.previewEntry}`;
  return (
    <Card>
      <div className="mb-3 flex flex-wrap items-center gap-3 text-xs text-slate-400">
        <span>
          Preview de <code className="text-slate-200">{d.previewEntry}</code>, isolado do AgentHub (sem cookies, sem acesso à API e sem rede externa).
        </span>
        <a className="btn-ghost ml-auto" href={src} target="_blank" rel="noreferrer">
          Abrir em nova aba ↗
        </a>
      </div>
      <iframe
        title="Preview da entrega"
        src={src}
        sandbox="allow-scripts allow-forms"
        referrerPolicy="no-referrer"
        className="h-[560px] w-full rounded-xl border border-white/10 bg-white"
      />
    </Card>
  );
}

function Artifacts({ d, mission, securityBlocking }: { d: D; mission: MissionLite; securityBlocking: number }) {
  const pending = mission.approvals.find((a) => a.kind === "MERGE" && a.status === "PENDING");
  const blocked = (pending?.payload as { blocked?: string } | null)?.blocked ?? securityBlockText(securityBlocking);
  return (
    <Card>
      {blocked && <div className="mb-4 rounded-xl border border-rose-400/30 bg-rose-500/10 p-3 text-sm text-rose-200">{blocked}</div>}
      {d.artifacts.length === 0 || securityBlocking > 0 ? (
        <p className="text-sm text-slate-500">
          {securityBlocking > 0
            ? "Downloads retidos enquanto o portão de segurança bloquear a entrega."
            : "Os artefatos (.zip e .patch) são gerados depois da revisão da Vera e do portão de segurança, após a varredura de segredos."}
        </p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {d.artifacts.map((a) => (
            <li key={a.id} className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-4">
              <div className="flex items-center gap-2">
                <Badge tone="border-violet-400/40 text-violet-300">.{a.kind}</Badge>
                <span className="min-w-0 flex-1 truncate font-mono text-xs text-slate-200">{a.fileName}</span>
              </div>
              <p className="mt-2 text-xs text-slate-500">
                {a.kind === "zip"
                  ? d.repository.kind === "NEW_PROJECT"
                    ? "Projeto completo."
                    : "Arquivos alterados (+ ENTREGA.md com os removidos)."
                  : "Diff completo: aplique com git apply."}{" "}
                {(a.sizeBytes / 1024).toFixed(1)} KB · sha256 {a.sha256.slice(0, 12)}…
              </p>
              <a className="btn-primary mt-3 inline-flex" href={`/api/deliveries/${d.id}/artifacts/${a.kind}`} download>
                Baixar {a.kind === "zip" ? ".zip" : ".patch"}
              </a>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function PullRequestView({ d, securityBlocked }: { d: D; securityBlocked: boolean }) {
  const pr = d.pullRequest;
  if (!pr) {
    return (
      <Card>
        <p className="text-sm text-slate-500">O Atlas escreve o título e a descrição do PR quando a Vera aprova o código.</p>
      </Card>
    );
  }
  const unavailable = pr.status === "UNAVAILABLE";
  const checksTone = pr.checksStatus === "success" ? "text-emerald-300" : pr.checksStatus === "failure" ? "text-rose-300" : "text-amber-300";
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-3">
        <Badge tone={unavailable ? "border-slate-500/40 text-slate-400" : pr.status === "MERGED" ? "border-emerald-400/40 text-emerald-300" : "border-cyan-400/40 text-cyan-300"}>
          {prStatusLabel[pr.status]}
        </Badge>
        {pr.number && pr.url && (
          <a href={pr.url} target="_blank" rel="noreferrer" className="text-sm text-cyan-300 hover:underline">
            #{pr.number} no GitHub ↗
          </a>
        )}
        <div className="ml-auto">
          <PullRequestActions workspaceId={d.id} canOpen={!unavailable && d.status !== "REJECTED" && !securityBlocked} opened={!!pr.number} />
        </div>
      </div>
      {securityBlocked && !pr.number && (
        <div className="mt-4 rounded-xl border border-rose-400/30 bg-rose-500/10 p-3 text-sm text-rose-200">{securityBlockText(1)?.replace("1 achado(s)", "achado(s)")}</div>
      )}
      {unavailable && pr.unavailableReason && (
        <div className="mt-4 rounded-xl border border-white/10 bg-white/[0.03] p-3 text-sm text-slate-300">
          <strong className="text-white">PR indisponível.</strong> {pr.unavailableReason}
        </div>
      )}
      {pr.number && (
        <div className="mt-4 rounded-xl border border-white/[0.06] bg-white/[0.02] p-3 text-sm">
          <div className="flex items-center gap-2">
            <span className="label">Checks do GitHub</span>
            <span className={checksTone}>{pr.checksStatus ?? "—"}</span>
            {pr.checkedAt && <span className="ml-auto text-xs text-slate-500">atualizado {dateTime(pr.checkedAt)}</span>}
          </div>
          {pr.checksSummary && <pre className="mt-2 whitespace-pre-wrap font-mono text-xs text-slate-400">{pr.checksSummary}</pre>}
        </div>
      )}
      <div className="label mb-2 mt-5">Título</div>
      <p className="text-sm text-white">{pr.title}</p>
      <div className="label mb-2 mt-5">Descrição (escrita pelo Atlas)</div>
      <div className="prose-result max-h-96 overflow-auto rounded-xl bg-white/[0.02] p-4 text-[13px]">{pr.body}</div>
      <p className="mt-4 text-xs text-slate-500">O merge acontece só pelo botão de aprovação no Resumo, depois da sua decisão.</p>
    </Card>
  );
}
