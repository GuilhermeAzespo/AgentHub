import { NextResponse } from "next/server";
import { isResponse, requireApiUser } from "@/auth/guard";
import { getSecurityService } from "@/lib/runtime";
import { prisma } from "@/persistence/db";
import { scanReportMarkdown } from "@/security/report";
import { latestScanReport } from "@/security/report-store";

export const dynamic = "force-dynamic";

/** Exporta o relatório (report.pdf ou report.md) ou o SBOM CycloneDX (sbom.json) de uma execução. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string; format: string }> }) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const { id, format } = await params;
  const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
  if (format === "report.pdf") {
    const scan = await prisma.securityScan.findUnique({ where: { id }, select: { status: true } });
    if (!scan) return NextResponse.json({ error: "Execução não encontrada" }, { status: 404 });
    // ?v=N: versão específica do histórico (as antigas nunca são apagadas).
    const vParam = Number(new URL(req.url).searchParams.get("v"));
    if (Number.isInteger(vParam) && vParam > 0) {
      const old = await prisma.securityReport.findFirst({ where: { scanId: id, version: vParam }, orderBy: { generatedAt: "desc" } });
      if (!old) return NextResponse.json({ error: "Versão do relatório não encontrada" }, { status: 404 });
      return new NextResponse(new Uint8Array(old.content), {
        headers: { ...headers, "Content-Type": "application/pdf", "Content-Length": String(old.sizeBytes), "Content-Disposition": `attachment; filename="${old.fileName}"`, "X-Report-SHA256": old.sha256 },
      });
    }
    let r = await latestScanReport(prisma, id);
    if (!r) {
      if (scan.status === "RUNNING") return NextResponse.json({ error: "A execução ainda está rodando: o PDF sai automaticamente ao final." }, { status: 409 });
      // Execução antiga, de antes do PDF: gera agora a partir dos dados salvos.
      await getSecurityService().generateReport(id, user.email);
      r = await latestScanReport(prisma, id);
    }
    if (!r) return NextResponse.json({ error: "PDF indisponível" }, { status: 500 });
    const inline = new URL(req.url).searchParams.get("ver") === "1";
    return new NextResponse(new Uint8Array(r.content), {
      headers: {
        ...headers,
        "Content-Type": "application/pdf",
        "Content-Length": String(r.sizeBytes),
        "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${r.fileName}"`,
        "X-Report-SHA256": r.sha256,
      },
    });
  }
  if (format === "report.md") {
    try {
      const { fileName, markdown } = await scanReportMarkdown(prisma, id);
      return new NextResponse(markdown, { headers: { ...headers, "Content-Type": "text/markdown; charset=utf-8", "Content-Disposition": `attachment; filename="${fileName}"` } });
    } catch {
      return NextResponse.json({ error: "Execução não encontrada" }, { status: 404 });
    }
  }
  if (format === "sbom.json") {
    const scan = await prisma.securityScan.findUnique({ where: { id }, select: { sbom: true } });
    if (!scan?.sbom) return NextResponse.json({ error: "Esta execução não gerou SBOM" }, { status: 404 });
    return new NextResponse(JSON.stringify(scan.sbom, null, 2), {
      headers: { ...headers, "Content-Type": "application/vnd.cyclonedx+json", "Content-Disposition": `attachment; filename="sbom-${id.slice(-8)}.cdx.json"` },
    });
  }
  return NextResponse.json({ error: "Formato inválido" }, { status: 400 });
}
