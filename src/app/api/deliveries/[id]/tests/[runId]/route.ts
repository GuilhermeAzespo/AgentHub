import { NextResponse } from "next/server";
import { isResponse, requireApiUser } from "@/auth/guard";
import { prisma } from "@/persistence/db";

export const dynamic = "force-dynamic";

/** Log completo de um comando de teste/build. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string; runId: string }> }) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const { id, runId } = await params;
  const run = await prisma.testRun.findFirst({ where: { id: runId, workspaceId: id } });
  if (!run) return NextResponse.json({ error: "Execução não encontrada" }, { status: 404 });
  return new NextResponse(run.log, {
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}
