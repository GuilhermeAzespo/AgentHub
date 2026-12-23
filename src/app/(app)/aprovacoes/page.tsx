import Link from "next/link";
import { getApprovals } from "@/lib/queries";
import { ApprovalActions } from "@/components/Actions";
import { Avatar, Badge, Card, Empty, PageHeader, SectionTitle, dateTime } from "@/components/ui";
import { approvalKindLabel, approvalStatusLabel } from "@/domain/labels";
import { openBlockingFindings, openSecurityAlerts } from "@/security/queries";
import { SEVERITY_LABEL, STATUS_LABEL, type FindingStatus } from "@/security/types";
import { AckAlert } from "@/components/security/SecurityActions";

export const dynamic = "force-dynamic";

export default async function ApprovalsPage() {
  const [{ pending, decided }, alerts, blockers] = await Promise.all([getApprovals(), openSecurityAlerts(10), openBlockingFindings(15)]);
  return (
    <>
      <PageHeader
        title="Aprovações"
        subtitle="Ações sensíveis, planos, estouros de orçamento, missões travadas, entregas de código e correções de segurança esperam sua decisão aqui. Nada sensível é executado nem mesclado sem aprovação."
      />
      {blockers.length > 0 && (
        <Card className="mb-6 border-rose-400/40 bg-rose-500/[0.06]">
          <SectionTitle action={<Link href="/seguranca?severidade=HIGH#achados" className="text-xs text-cyan-300 hover:underline">Ver achados →</Link>}>
            Críticos/altos ainda abertos ({blockers.length})
          </SectionTitle>
          <p className="mb-2 text-xs text-slate-400">Saem desta lista só com correção + reteste da Bia, falso positivo justificado ou aceite de risco com prazo. Marcar um aviso como visto não esconde nada aqui.</p>
          <ul className="grid gap-1.5">
            {blockers.map((f) => (
              <li key={f.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                <Badge tone="border-rose-400/50 text-rose-200">{SEVERITY_LABEL[f.severity]}</Badge>
                <Link href={`/seguranca/achados/${f.id}`} className="min-w-0 flex-1 text-slate-100 hover:underline">
                  {f.title}
                </Link>
                <span className="text-xs text-slate-500">
                  {f.repository?.name ?? "projeto"}
                  {f.workspace ? " · entrega em andamento" : ""} · {STATUS_LABEL[f.status as FindingStatus]}
                  {f.seenCount > 1 ? ` · visto ${f.seenCount} vezes` : ""}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {alerts.length > 0 && (
        <Card className="mb-6 border-rose-400/30 bg-rose-500/[0.04]">
          <SectionTitle action={<Link href="/seguranca" className="text-xs text-cyan-300 hover:underline">Abrir painel de Segurança →</Link>}>
            Atenção: avisos de segurança ({alerts.length})
          </SectionTitle>
          <ul className="grid gap-2">
            {alerts.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                <span className="min-w-0 flex-1">
                  <span className="text-slate-100">{a.title}</span>
                  {a.occurrences > 1 && <span className="ml-1 text-xs text-amber-200">({a.occurrences} ocorrências, última {dateTime(a.lastAt)})</span>}{" "}
                  <span className="text-xs text-slate-400">— {a.body}</span>
                </span>
                {a.findingId && (
                  <Link className="text-xs text-cyan-300 hover:underline" href={`/seguranca/achados/${a.findingId}`}>
                    ver achado
                  </Link>
                )}
                <AckAlert id={a.ids.join(",")} />
              </li>
            ))}
          </ul>
        </Card>
      )}
      {pending.length === 0 ? (
        <Empty>Nenhuma aprovação pendente.</Empty>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {pending.map((a) => (
            <div key={a.id} className="card card-pad border-amber-400/25">
              <div className="flex items-center justify-between gap-2">
                <Badge tone="border-amber-400/40 text-amber-300">{approvalKindLabel[a.kind]}</Badge>
                <span className="text-xs text-slate-500">{dateTime(a.createdAt)}</span>
              </div>
              <h3 className="mt-3 font-display text-lg font-semibold text-white">{a.title}</h3>
              <p className="mt-2 text-sm text-slate-400">
                <span className="text-slate-300">Motivo:</span> {a.reason}
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-slate-500">
                {a.requestedBy && (
                  <span className="flex items-center gap-1.5">
                    <Avatar name={a.requestedBy.name} color={a.requestedBy.avatarColor} size={18} />
                    pedido por {a.requestedBy.name}
                  </span>
                )}
                <Link href={`/missoes/${a.mission.id}`} className="text-cyan-300 hover:underline">
                  {a.mission.title}
                </Link>
                {a.task && <span>tarefa {a.task.key}</span>}
              </div>
              {a.kind === "MERGE" ? (
                <Link href={`/missoes/${a.mission.id}?aba=entrega`} className="btn-primary mt-4 inline-flex">
                  Revisar entrega (diff, testes, preview)
                </Link>
              ) : (
                <ApprovalActions approvalId={a.id} kind={a.kind} payload={a.payload} />
              )}
            </div>
          ))}
        </div>
      )}

      {decided.length > 0 && (
        <Card className="mt-8">
          <SectionTitle>Histórico de decisões</SectionTitle>
          <ul className="divide-y divide-white/[0.05] text-sm">
            {decided.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-3 py-2.5">
                <Badge tone={a.status === "APPROVED" ? "border-emerald-400/40 text-emerald-300" : "border-rose-400/40 text-rose-300"}>
                  {approvalStatusLabel[a.status]}
                </Badge>
                <span className="flex-1 text-slate-300">{a.title}</span>
                {a.decisionNote && <span className="text-xs italic text-slate-500">“{a.decisionNote}”</span>}
                <span className="text-xs text-slate-500">{dateTime(a.decidedAt)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
