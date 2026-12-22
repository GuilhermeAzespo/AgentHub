import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Card, PageHeader, SectionTitle } from "@/components/ui";
import { FindingRow, ScanStatusBadge, SimBadge, ToolTable, scanKindLabel } from "@/components/security/bits";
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
            <AutoRefresh active={scan.status === "RUNNING"} />
            <a className="btn-ghost" href={`/api/security/scans/${scan.id}/report.md`}>
              Exportar Markdown
            </a>
            <Link className="btn-ghost" href={`/relatorio-seguranca/${scan.id}`} target="_blank">
              Versão PDF
            </Link>
            {scan.sbom != null && (
              <a className="btn-ghost" href={`/api/security/scans/${scan.id}/sbom.json`}>
                SBOM (CycloneDX)
              </a>
            )}
          </>
        }
      />
      <div className="mb-6 flex flex-wrap items-center gap-2">
        <ScanStatusBadge s={scan.status} />
        {scan.isSimulated && <SimBadge />}
        {scan.mission && (
          <Link className="text-xs text-cyan-300 hover:underline" href={`/missoes/${scan.mission.id}?aba=entrega&parte=seguranca`}>
            Entrega: {scan.mission.title}
          </Link>
        )}
      </div>

      <div className="grid gap-4">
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
