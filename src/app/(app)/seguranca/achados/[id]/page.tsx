import Link from "next/link";
import { PHASE_LABEL, type PhaseKey } from "@/security/target";
import { notFound } from "next/navigation";
import { Avatar, Badge, Card, PageHeader, SectionTitle } from "@/components/ui";
import { SeverityBadge, SimBadge, StatusBadge, scanKindLabel } from "@/components/security/bits";
import { FindingDecision } from "@/components/security/SecurityActions";
import { getFindingDetail } from "@/security/queries";
import { formatSP } from "@/security/schedule";
import { STATUS_LABEL, effectiveStatus, isBlocking, type FindingStatus } from "@/security/types";

export const dynamic = "force-dynamic";

interface Hist {
  at: string;
  by: string;
  note: string;
  to?: FindingStatus;
}

export default async function FindingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const f = await getFindingDetail(id);
  if (!f) notFound();
  const st = effectiveStatus(f);
  const blocking = isBlocking(f);
  const history = (Array.isArray(f.history) ? f.history : []) as unknown as Hist[];
  const expired = f.status === "RISK_ACCEPTED" && st === "OPEN";

  return (
    <>
      <div className="mb-3 text-xs text-slate-500">
        <Link href="/seguranca" className="text-cyan-300 hover:underline">
          Segurança
        </Link>{" "}
        / achado
      </div>
      <PageHeader title={f.title} subtitle={f.repository ? `Projeto ${f.repository.name}${f.mission ? ` · missão “${f.mission.title}”` : ""}` : undefined} />
      <div className="mb-6 flex flex-wrap items-center gap-2">
        <SeverityBadge s={f.severity} />
        <StatusBadge s={st} />
        {blocking && <Badge tone="border-rose-400/50 text-rose-200">bloqueia merge, entrega e deploy</Badge>}
        {expired && <Badge tone="border-rose-400/50 text-rose-200">aceite de risco vencido: bloqueio voltou</Badge>}
        {f.isSimulated && <SimBadge />}
        {f.cwe && <Badge>{f.cwe}</Badge>}
        {f.cvss != null && <Badge>CVSS {f.cvss}</Badge>}
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <div className="grid content-start gap-4 xl:col-span-2">
          <Card>
            <SectionTitle>Descrição</SectionTitle>
            <p className="whitespace-pre-wrap text-sm text-slate-300">{f.description || "—"}</p>
            {f.location && (
              <>
                <div className="label mb-1 mt-5">Local</div>
                <code className="text-xs text-slate-200">{f.location}</code>
              </>
            )}
            {f.targetHost && (
              <>
                <div className="label mb-1 mt-5">Alvo testado</div>
                <p className="text-xs text-slate-300">
                  {f.targetId ? (
                    <Link className="font-mono text-cyan-300 hover:underline" href={`/seguranca/alvos/${f.targetId}`}>
                      {f.targetHost}
                    </Link>
                  ) : (
                    <code>{f.targetHost}</code>
                  )}
                  {f.targetPort ? <span className="font-mono">:{f.targetPort}</span> : null}
                  {f.targetPath ? <span className="font-mono">{f.targetPath}</span> : null}
                  {f.targetIp ? <span className="text-slate-500"> · IP {f.targetIp}</span> : null}
                  {f.phase ? <span className="text-slate-500"> · fase: {PHASE_LABEL[f.phase as PhaseKey] ?? f.phase}</span> : null}
                </p>
              </>
            )}
            {f.evidence && (
              <>
                <div className="label mb-1 mt-5">Evidência (mascarada)</div>
                <pre className="max-h-60 overflow-auto whitespace-pre-wrap rounded-xl bg-navy-950/80 p-3 font-mono text-[11px] text-slate-300">{f.evidence}</pre>
              </>
            )}
            {f.impact && (
              <>
                <div className="label mb-1 mt-5">Impacto</div>
                <p className="text-sm text-slate-300">{f.impact}</p>
              </>
            )}
          </Card>
          <Card className="border-sky-400/20">
            <SectionTitle>Recomendação da Bia (Blue Team)</SectionTitle>
            <p className="whitespace-pre-wrap text-sm text-slate-300">{f.recommendation || "Aguardando a triagem da Bia."}</p>
            {f.retestCriteria && (
              <>
                <div className="label mb-1 mt-4">Critério de reteste</div>
                <p className="text-sm text-slate-300">{f.retestCriteria}</p>
              </>
            )}
            {f.triageNote && <p className="mt-3 text-xs text-slate-400">Triagem: {f.triageNote}</p>}
            <p className="mt-3 text-xs text-slate-500">
              Visto {f.seenCount} {f.seenCount === 1 ? "vez" : "vezes"}
              {f.lastSeenAt ? ` · última vez em ${f.lastSeenAt.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" })}` : ""}
              {f.status === "DUPLICATE" && f.duplicateOfId ? " · duplicado, mesclado em outro achado" : ""}
            </p>
            {f.status === "DUPLICATE" && f.duplicateOfId && (
              <Link className="mt-1 inline-block text-xs text-cyan-300 hover:underline" href={`/seguranca/achados/${f.duplicateOfId}`}>
                Abrir o achado original →
              </Link>
            )}
            {f.suppression && (
              <p className="mt-2 rounded-lg border border-white/[0.06] bg-white/[0.02] p-2 text-xs text-slate-400">
                Falso positivo registrado por <span className="text-slate-200">{f.suppression.decidedBy}</span> ({f.suppression.source === "usuario" ? "decisão manual" : f.suppression.source === "bia" ? "triagem da Bia" : "regra de contexto"}), válido até{" "}
                {f.suppression.validUntil.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}
                {f.suppression.revokedAt ? " — revogado" : ""}. Motivo: {f.suppression.reason}. Vale para as próximas checagens deste projeto; reabrir o achado revoga.
              </p>
            )}
          </Card>
          <Card>
            <SectionTitle>Histórico</SectionTitle>
            {history.length === 0 ? (
              <p className="text-sm text-slate-500">Sem eventos.</p>
            ) : (
              <ol className="grid gap-2 text-sm">
                {history.map((h, i) => (
                  <li key={i} className="flex flex-wrap gap-x-3 border-l-2 border-white/10 pl-3">
                    <span className="text-xs tabular-nums text-slate-500">{formatSP(new Date(h.at))}</span>
                    <span className="text-xs font-semibold text-slate-300">{h.by}</span>
                    {h.to && <span className="text-xs text-slate-400">→ {STATUS_LABEL[h.to] ?? h.to}</span>}
                    <span className="w-full text-slate-300">{h.note}</span>
                  </li>
                ))}
              </ol>
            )}
          </Card>
        </div>

        <div className="grid content-start gap-4">
          <Card>
            <dl className="grid gap-3 text-sm">
              <Row label="Ferramenta">
                {f.tool} <span className="text-xs text-slate-500">({f.ruleId})</span>
              </Row>
              <Row label="Categoria">{f.category}</Row>
              <Row label="Responsável">
                {f.assigneeAgent ? (
                  <span className="inline-flex items-center gap-1.5">
                    <Avatar name={f.assigneeAgent.name} color={f.assigneeAgent.avatarColor} size={18} />
                    {f.assigneeAgent.name}
                  </span>
                ) : (
                  "—"
                )}
              </Row>
              <Row label="Prazo">{f.dueAt ? formatSP(f.dueAt) : "—"}</Row>
              <Row label="Retestes que reproduziram">{f.retestCount}</Row>
              <Row label="Encontrado em">
                <Link className="text-cyan-300 hover:underline" href={`/seguranca/varreduras/${f.scan.id}`}>
                  {scanKindLabel(f.scan.kind)} · {formatSP(f.scan.startedAt)}
                </Link>
              </Row>
              {f.lastSeenScanId && f.lastSeenScanId !== f.scan.id && (
                <Row label="Visto por último">
                  <Link className="text-cyan-300 hover:underline" href={`/seguranca/varreduras/${f.lastSeenScanId}`}>
                    execução mais recente
                  </Link>
                </Row>
              )}
              {f.fixedAt && <Row label="Corrigido em">{formatSP(f.fixedAt)}</Row>}
              {f.riskAcceptedUntil && (
                <Row label="Aceite de risco">
                  {f.riskAcceptedBy} até {formatSP(f.riskAcceptedUntil)}
                  {f.riskJustification && <span className="mt-1 block text-xs text-slate-400">“{f.riskJustification}”</span>}
                </Row>
              )}
              {f.mission && (
                <Row label="Entrega">
                  <Link className="text-cyan-300 hover:underline" href={`/missoes/${f.mission.id}?aba=entrega&parte=seguranca`}>
                    {f.mission.title}
                  </Link>
                </Row>
              )}
            </dl>
          </Card>
          <Card>
            <SectionTitle>Sua decisão</SectionTitle>
            <p className="mb-3 text-xs text-slate-400">
              O caminho normal é corrigir e passar no reteste do Rex. Se não der agora, registre o aceite de risco com justificativa e validade (máx. 90 dias).
            </p>
            <FindingDecision findingId={f.id} status={st} blocking={blocking} />
          </Card>
        </div>
      </div>
    </>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-[11px] uppercase tracking-wider text-slate-500">{label}</dt>
      <dd className="mt-0.5 text-slate-200">{children}</dd>
    </div>
  );
}
