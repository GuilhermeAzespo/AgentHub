import { NextResponse } from "next/server";
import { prisma } from "@/persistence/db";
import { runInBackground } from "@/lib/runtime";
import { isResponse, requireApiUser } from "@/auth/guard";

export const dynamic = "force-dynamic";

/** Inicia ou retoma a missão (em segundo plano). */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const { id } = await params;
  const mission = await prisma.mission.findUnique({ where: { id }, select: { status: true } });
  if (!mission) return NextResponse.json({ error: "Missão não encontrada" }, { status: 404 });
  if (["COMPLETED", "FAILED", "CANCELLED"].includes(mission.status)) {
    return NextResponse.json({ error: "A missão já foi encerrada" }, { status: 409 });
  }
  try {
    runInBackground(id);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
  return NextResponse.json({ ok: true }, { status: 202 });
}
