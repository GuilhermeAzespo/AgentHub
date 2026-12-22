import { NextResponse } from "next/server";
import { isResponse, requireApiUser } from "@/auth/guard";
import { prisma } from "@/persistence/db";
import { scanReportMarkdown } from "@/security/report";

export const dynamic = "force-dynamic";

/** Exporta o relatório (report.md) ou o SBOM CycloneDX (sbom.json) de uma execução. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string; format: string }> }) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const { id, format } = await params;
  const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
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
