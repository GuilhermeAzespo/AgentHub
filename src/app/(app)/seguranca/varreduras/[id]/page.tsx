import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Card, PageHeader, SectionTitle } from "@/components/ui";
import { FindingRow, PhaseList, ScanStatusBadge, SimBadge, ToolTable, scanKindLabel } from "@/components/security/bits";
import { AiAnalysisActions, RegenerateReport, StopScan } from "@/components/security/TargetActions";
import { AI_CAUSE_LABEL, aiNotice, MAX_AI_ATTEMPTS, readAnalysis } from "@/security/ai-status";
import { phasesOf } from "@/security/phases";
import type { TargetSnapshot } from "@/security/targets";
import { getScanDetail } from "@/security/queries";
import { scanFindings } from "@/security/report";
import { formatSP } from "@/security/schedule";
import { effectiveStatus, type ToolRun } from "@/security/types";
import { prisma } from "@/persistence/db";

export const dynamic = "force-dynamic";

export default async function ScanPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const scan = await getScanDetail(id);
  if (!scan) notFound();
  const findings = (await scanFindings(prisma, id)).map((f) => ({ ...f, effective: effectiveStatus(f) }));
  const tools = (Array.isArray(scan.tools) ? scan.tools : []) as unknown as ToolRun[];
  const missing = tools.filter((t) => t.status === "unavailable");
  const running = scan.status === "RUNNING";
  const phases = phasesOf(scan);
  // O PDF é a última fase: roda logo depois do resultado final.
  const reporting = !running && phases.some((p) => p.key === "report" && (p.status === "running" || p.status === "pending")) && Date.now() - (scan.finishedAt?.getTime() ?? 0) < 5 * 60_000;
  const ai = readAnalysis(scan.aiAnalysis);
  const notice = aiNotice(ai, scan.aiStatus, formatSP);
  const showAi = !running && (scan.aiStatus === "pending" || scan.aiStatus === "deterministic" || scan.aiStatus === "superseded");
  const snap = (scan.targetSnapshot ?? null) as (TargetSnapshot & { pinnedIp?: string | null; requests?: number; blocked?: string[]; stopped?: boolean }) | null;

  return (
    <>
      <div className="mb-3 text-xs text-slate-500">
        <Link href="/seguranca" className="text-cyan-300 hover:underline">
          Segurança
        </Link>{" "}
        / execução
      </div>
      <PageHeader
        title={`${scanKindLabel(scan.kind)} · ${scan.repository?.name ?? "projeto"}`}
        subtitle={`${formatSP(scan.startedAt)} (horário de Brasília) · ${scan.trigger}${scan.round > 1 ? ` · rodada ${scan.round}` : ""} · ${Math.round(scan.durationMs / 1000)} s`}
        actions={
          <>
            <AutoRefresh active={running || reporting} />
            {running ? (
              <StopScan id={scan.id} />
            ) : reporting ? (
              <span className="text-xs text-cyan-300">Gerando o relatório em PDF…</span>
            ) : (
              <>
                <a className="btn-primary" href={`/api/security/scans/${scan.id}/report.pdf`}>
                  Baixar relatório em PDF
                </a>
                <a className="btn-ghost" href={`/api/security/scans/${scan.id}/report.pdf?ver=1`} target="_blank" rel="noopener">
                  Ver PDF
                </a>
              </>
            )}
            <a className="btn-ghost" href={`/api/security/scans/${scan.id}/report.md`}>
              Exportar Markdown
            </a>
            {scan.sbom != null && (
              <a className="btn-ghost" href={`/api/security/scans/${scan.id}/sbom.json`}>
                SBOM (CycloneDX)
              </a>
            )}
          </>
        }
      />
      <div className="mb-6 flex flex-wrap items-center gap-2">
        <ScanStatusBadge s={scan.status} ai={scan.aiStatus} />
        {scan.isSimulated && <SimBadge />}
        {scan.mission && (
          <Link className="text-xs text-cyan-300 hover:underline" href={`/missoes/${scan.mission.id}?aba=entrega&parte=seguranca`}>
            Entrega: {scan.mission.title}
          </Link>
        )}
      </div>

      <div className="grid gap-4">
        {showAi && (
          <Card className="border-amber-400/40 bg-amber-500/[0.05]">
            <SectionTitle>Análise de IA {scan.aiStatus === "pending" ? "pendente" : scan.aiStatus === "deterministic" ? "não feita (decisão registrada)" : "substituída"}</SectionTitle>
            {notice && <p className="text-sm text-amber-100">{notice}</p>}
            <dl className="mt-3 grid grid-cols-[auto,1fr] gap-x-4 gap-y-1 text-sm">
              <dt className="text-slate-500">Ferramentas automáticas</dt>
              <dd className="text-slate-200">concluídas (resultado acima vale só por elas)</dd>
              <dt className="text-slate-500">Rex (Red Team)</dt>
              <dd className="text-slate-300">{ai.rex.status === "done" ? "concluído" : ai.rex.status === "pending" ? `pendente${ai.rex.note ? ` — ${ai.rex.note}` : ""}` : "não planejado nesta execução"}</dd>
              <dt className="text-slate-500">Bia (Blue Team)</dt>
              <dd className="text-slate-300">{ai.bia.status === "done" ? "concluída" : ai.bia.status === "pending" ? `pendente${ai.bia.note ? ` — ${ai.bia.note}` : ""}` : "nada para triar"}</dd>
              <dt className="text-slate-500">Causa</dt>
              <dd className="text-slate-300">{ai.cause ? AI_CAUSE_LABEL[ai.cause] : "—"}{ai.lastError ? <span className="block text-xs text-slate-500">{ai.lastError}</span> : null}</dd>
              <dt className="text-slate-500">Tentativas</dt>
              <dd className="text-slate-300">
                {ai.attempts} de {MAX_AI_ATTEMPTS} automáticas
                {scan.aiNextRetryAt ? ` · próxima por volta de ${formatSP(scan.aiNextRetryAt)}${ai.retrySource === "provider" ? " (depois do reset informado pelo provedor)" : " (espera crescente)"}` : scan.aiStatus === "pending" ? " · sem nova tentativa automática" : ""}
              </dd>
              {ai.decision && (
                <>
                  <dt className="text-slate-500">Decisão</dt>
                  <dd className="text-slate-300">
                    {ai.decision.kind === "deterministic" ? "seguir só com o determinístico" : ai.decision.kind === "wait" ? "aguardar o reset" : "pediu modelo pago (pago continua desligado)"} · {ai.decision.by} · {formatSP(new Date(ai.decision.at))}
                    {ai.decision.note ? ` · “${ai.decision.note}”` : ""}
                  </dd>
                </>
              )}
            </dl>
            {ai.plan && ai.plan.plan.length > 0 && (
              <>
                <div className="label mb-1 mt-4">Triagem determinística (sem IA) · {ai.plan.items} achado(s) em {ai.plan.groups.length} grupo(s)</div>
                <ul className="grid gap-0.5 text-xs text-slate-300">
                  {ai.plan.plan.map((l, i) => (
                    <li key={i}>{l}</li>
                  ))}
                </ul>
                <p className="mt-1 text-[11px] text-slate-500">Severidade da regra, recomendação e reteste padrão, dono pela categoria. Nada foi confirmado nem descartado sem a Bia.</p>
              </>
            )}
            {scan.aiStatus !== "superseded" && (
              <div className="mt-4">
                <AiAnalysisActions id={scan.id} status={scan.aiStatus} allFreeOut={ai.cause === "quota" || ai.cause === "no_provider"} />
              </div>
            )}
          </Card>
        )}
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <SectionTitle>Alvo</SectionTitle>
            {snap ? (
              <dl className="grid grid-cols-[auto,1fr] gap-x-4 gap-y-1 text-sm">
                <dt className="text-slate-500">Empresa / projeto</dt>
                <dd className="text-slate-200">
                  {snap.company ?? scan.repository?.company?.name ?? "—"} · {snap.project ?? scan.repository?.name ?? "—"}
                </dd>
                <dt className="text-slate-500">Alvo</dt>
                <dd>
                  {scan.target ? (
                    <Link className="break-all font-mono text-xs text-cyan-300 hover:underline" href={`/seguranca/alvos/${scan.target.id}`}>
                      {snap.url}
                    </Link>
                  ) : (
                    <code className="break-all text-xs text-slate-300">{snap.url}</code>
                  )}{" "}
                  <span className="text-xs text-slate-500">({snap.kindLabel})</span>
                </dd>
                <dt className="text-slate-500">Ambiente</dt>
                <dd className="text-slate-300">{snap.environmentLabel}</dd>
                <dt className="text-slate-500">IPs</dt>
                <dd className="font-mono text-xs text-slate-300">
                  {snap.ips?.join(", ") || "—"}
                  {snap.pinnedIp ? ` · conexão fixada em ${snap.pinnedIp}` : ""}
                </dd>
                <dt className="text-slate-500">Autorização</dt>
                <dd className="text-slate-300">
                  {snap.authorization.label}
                  {snap.authorization.by ? ` · ${snap.authorization.by}` : ""}
                  {snap.authorization.expiresAt ? ` · até ${formatSP(new Date(snap.authorization.expiresAt))}` : ""}
                </dd>
                <dt className="text-slate-500">Limites</dt>
                <dd className="text-slate-300">
                  {snap.limits.maxRps} req/s · {snap.limits.maxConcurrency} em paralelo · até {snap.limits.maxDurationMin} min
                  {typeof snap.requests === "number" ? ` · ${snap.requests} requisição(ões) feitas` : ""}
                </dd>
                {snap.blocked && snap.blocked.length > 0 && (
                  <>
                    <dt className="text-rose-300">Bloqueado</dt>
                    <dd className="text-rose-200">{snap.blocked.join("; ")}</dd>
                  </>
                )}
              </dl>
            ) : (
              <p className="text-sm text-slate-400">Somente código/repositório: nenhum alvo foi testado nesta execução.</p>
            )}
          </Card>
          <Card>
            <SectionTitle>Progresso</SectionTitle>
            <PhaseList phases={phases} />
            {scan.stoppedBy && <p className="mt-2 text-xs text-slate-400">Interrompida por {scan.stoppedBy}.</p>}
          </Card>
        </div>
        {!running && (
          <Card>
            <SectionTitle action={<RegenerateReport id={scan.id} />}>Relatório em PDF</SectionTitle>
            {scan.reports.length === 0 ? (
              <p className="text-sm text-slate-500">O PDF é gerado no fim de cada checagem. Se ainda não existir, “Baixar relatório em PDF” gera agora.</p>
            ) : (
              <ul className="grid gap-1.5 text-xs">
                {scan.reports.map((r, i) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                    <span className="font-mono text-slate-200">{r.fileName}</span>
                    <a className="text-cyan-300 hover:underline" href={`/api/security/scans/${scan.id}/report.pdf?v=${r.version}`}>
                      v{r.version}
                    </a>
                    {(r.aiStatus === "pending" || r.aiStatus === "deterministic") && <span className="text-amber-300">{r.aiStatus === "pending" ? "sem análise de IA" : "só determinístico"}</span>}
                    {r.isSimulated && <SimBadge />}
                    {i === 0 && <span className="text-emerald-300">atual</span>}
                    <span className="text-slate-500">
                      {formatSP(r.generatedAt)} · {Math.round(r.sizeBytes / 1024)} KB · por {r.generatedBy}
                    </span>
                    <span className="w-full break-all font-mono text-[10px] text-slate-600">sha256 {r.sha256}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        )}
        {scan.summary && (
          <Card>
            <SectionTitle>Resumo</SectionTitle>
            <p className="whitespace-pre-wrap text-sm text-slate-300">{scan.summary}</p>
            {scan.verdict && (
              <>
                <div className="label mb-1 mt-4">Parecer da Bia</div>
                <p className="whitespace-pre-wrap text-sm text-slate-300">{scan.verdict}</p>
              </>
            )}
          </Card>
        )}
        <Card>
          <SectionTitle>O que foi testado</SectionTitle>
          <p className="text-sm text-slate-300">{scan.scope || "—"}</p>
        </Card>
        <Card>
          <SectionTitle>Ferramentas</SectionTitle>
          <ToolTable tools={tools} />
          {missing.length > 0 && (
            <p className="mt-3 text-xs text-amber-200">
              Não rodaram por não estarem instaladas neste servidor: {missing.map((t) => t.name).join(", ")}. As verificações internas do AgentHub cobriram parte disso; veja
              docs/deploy-easypanel.md para instalar.
            </p>
          )}
        </Card>
        <Card>
          <SectionTitle>Achados ({findings.length})</SectionTitle>
          {findings.length === 0 ? (
            <p className="text-sm text-slate-500">Nenhum achado nesta execução.</p>
          ) : (
            <ul className="grid gap-2">
              {findings.map((f) => (
                <FindingRow key={f.id} f={f} />
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <SectionTitle>Log</SectionTitle>
          <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-xl bg-navy-950/80 p-3 font-mono text-[11px] leading-relaxed text-slate-300">{scan.log || "—"}</pre>
        </Card>
      </div>
    </>
  );
}
