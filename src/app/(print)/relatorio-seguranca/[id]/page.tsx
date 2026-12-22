import { notFound } from "next/navigation";
import { requireUser } from "@/auth/guard";
import { PrintButton } from "@/components/security/SecurityActions";
import { prisma } from "@/persistence/db";
import { scanFindings } from "@/security/report";
import { SCAN_KIND_LABEL, TOOL_STATUS_LABEL } from "@/security/report-labels";
import { formatSP } from "@/security/schedule";
import { SEVERITY_LABEL, STATUS_LABEL, effectiveStatus, type ToolRun } from "@/security/types";

export const dynamic = "force-dynamic";
export const metadata = { title: "Relatório de segurança" };

/** Relatório para impressão: “Imprimir / salvar em PDF” pelo navegador. */
export default async function PrintReport({ params }: { params: Promise<{ id: string }> }) {
  await requireUser();
  const { id } = await params;
  const scan = await prisma.securityScan.findUnique({ where: { id }, include: { repository: true, mission: true } });
  if (!scan) notFound();
  const findings = await scanFindings(prisma, id);
  const tools = (Array.isArray(scan.tools) ? scan.tools : []) as unknown as ToolRun[];

  return (
    <div className="print-sheet min-h-screen bg-white px-10 py-8 text-[13px] leading-relaxed text-slate-900">
      <div className="mx-auto max-w-3xl">
        <div className="mb-6 flex items-start justify-between gap-4">
          <div>
            <div className="text-xs uppercase tracking-wider text-slate-500">AgentHub · Relatório de segurança</div>
            <h1 className="mt-1 text-2xl font-bold">{scan.repository?.name ?? "Projeto"}</h1>
            <div className="text-slate-600">
              {SCAN_KIND_LABEL[scan.kind] ?? scan.kind} · {formatSP(scan.startedAt)} (horário de Brasília) · {Math.round(scan.durationMs / 1000)} s
              {scan.mission ? ` · missão “${scan.mission.title}”` : ""}
            </div>
          </div>
          <PrintButton />
        </div>
        {scan.isSimulated && (
          <p className="mb-4 rounded border border-amber-500 bg-amber-50 p-2 font-semibold text-amber-800">
            SIMULAÇÃO: ferramentas e respostas do Rex/Bia simuladas (MockProvider). Nada aqui vem de um teste real.
          </p>
        )}
        <p className="mb-4">
          <strong>Resultado:</strong>{" "}
          {scan.status === "PASSED" ? "aprovado" : scan.status === "BLOCKED" ? "BLOQUEADO (crítico/alto aberto)" : scan.status === "ERROR" ? "erro" : "em andamento"}
          <br />
          <strong>Escopo:</strong> {scan.scope || "—"}
        </p>
        {scan.summary && (
          <>
            <h2 className="mb-1 mt-6 text-lg font-bold">Resumo</h2>
            <p className="whitespace-pre-wrap">{scan.summary}</p>
          </>
        )}
        {scan.verdict && (
          <>
            <h2 className="mb-1 mt-6 text-lg font-bold">Parecer da Bia (Blue Team)</h2>
            <p className="whitespace-pre-wrap">{scan.verdict}</p>
          </>
        )}
        <h2 className="mb-2 mt-6 text-lg font-bold">Ferramentas</h2>
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-slate-300">
              <th className="py-1 pr-2">Ferramenta</th>
              <th className="py-1 pr-2">Tipo</th>
              <th className="py-1 pr-2">Situação</th>
              <th className="py-1 pr-2">Achados</th>
              <th className="py-1">Observação</th>
            </tr>
          </thead>
          <tbody>
            {tools.map((t, i) => (
              <tr key={i} className="border-b border-slate-200">
                <td className="py-1 pr-2 font-mono">{t.name}</td>
                <td className="py-1 pr-2">{t.kind}</td>
                <td className="py-1 pr-2">{TOOL_STATUS_LABEL[t.status] ?? t.status}</td>
                <td className="py-1 pr-2">{t.findings}</td>
                <td className="py-1">{t.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <h2 className="mb-2 mt-6 text-lg font-bold">Achados ({findings.length})</h2>
        {findings.length === 0 && <p>Nenhum achado nesta execução.</p>}
        {findings.map((f) => (
          <section key={f.id} className="mb-4 break-inside-avoid border-l-4 border-slate-300 pl-3">
            <h3 className="font-bold">
              [{SEVERITY_LABEL[f.severity]}] {f.title}
            </h3>
            <div className="text-xs text-slate-600">
              {STATUS_LABEL[effectiveStatus(f)]} · {f.tool} ({f.ruleId}) · {f.category}
              {f.cwe ? ` · ${f.cwe}` : ""}
              {f.location ? ` · ${f.location}` : ""}
              {f.dueAt ? ` · prazo ${formatSP(f.dueAt)}` : ""}
            </div>
            {f.description && <p className="mt-1">{f.description}</p>}
            {f.evidence && <pre className="mt-1 whitespace-pre-wrap bg-slate-100 p-2 font-mono text-[11px]">{f.evidence}</pre>}
            {f.impact && (
              <p className="mt-1">
                <strong>Impacto:</strong> {f.impact}
              </p>
            )}
            {f.recommendation && (
              <p className="mt-1">
                <strong>Recomendação da Bia:</strong> {f.recommendation}
              </p>
            )}
          </section>
        ))}
        <p className="mt-8 border-t border-slate-300 pt-2 text-xs text-slate-500">
          Evidências mascaradas. Rex (Red Team) ataca e prova; Bia (Blue Team) faz a triagem e define a correção.
        </p>
      </div>
    </div>
  );
}
