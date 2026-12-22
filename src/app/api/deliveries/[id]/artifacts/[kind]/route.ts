import { NextResponse } from "next/server";
import { isResponse, requireApiUser } from "@/auth/guard";
import { prisma } from "@/persistence/db";
import { WorkspaceFS } from "@/code/workspace";
import { deliverySecurityBlock } from "@/security/delivery-guard";

export const dynamic = "force-dynamic";

/** Download do .zip ou do .patch da entrega. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string; kind: string }> }) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const { id, kind } = await params;
  if (kind !== "zip" && kind !== "patch") return NextResponse.json({ error: "Artefato inválido" }, { status: 400 });
  const blocked = await deliverySecurityBlock(id);
  if (blocked) return NextResponse.json({ error: blocked }, { status: 423 });
  const art = await prisma.artifact.findUnique({ where: { workspaceId_kind: { workspaceId: id, kind } } });
  if (!art) return NextResponse.json({ error: "Artefato ainda não gerado" }, { status: 404 });
  const data = await new WorkspaceFS(id).readArtifact(art.fileName);
  if (!data) return NextResponse.json({ error: "Arquivo do artefato não encontrado no volume" }, { status: 410 });
  return new NextResponse(new Uint8Array(data), {
    headers: {
      "Content-Type": kind === "zip" ? "application/zip" : "text/x-diff; charset=utf-8",
      "Content-Disposition": `attachment; filename="${art.fileName}"`,
      "Content-Length": String(data.length),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
