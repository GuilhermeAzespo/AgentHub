import { NextResponse } from "next/server";
import { isResponse, requireApiUser } from "@/auth/guard";
import { getSecurityService } from "@/lib/runtime";
import { prisma } from "@/persistence/db";

export const dynamic = "force-dynamic";

/** Regenera o PDF de uma execução (inclusive antiga) a partir dos dados salvos. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const { id } = await params;
  const scan = await prisma.securityScan.findUnique({ where: { id }, select: { status: true } });
  if (!scan) return NextResponse.json({ error: "Execução não encontrada." }, { status: 404 });
  if (scan.status === "RUNNING") return NextResponse.json({ error: "A execução ainda está rodando: o PDF sai automaticamente ao final." }, { status: 409 });
  try {
    const r = await getSecurityService().generateReport(id, user.email);
    return NextResponse.json({ id: r.id, fileName: r.fileName, sha256: r.sha256, sizeBytes: r.sizeBytes, generatedAt: r.generatedAt }, { status: 201 });
  } catch (e) {
    console.error("[seguranca] regenerar PDF:", (e as Error).message);
    return NextResponse.json({ error: "Não foi possível gerar o PDF." }, { status: 500 });
  }
}
