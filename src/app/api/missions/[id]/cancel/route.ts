import { NextResponse } from "next/server";
import { prisma } from "@/persistence/db";
import { isResponse, requireApiUser } from "@/auth/guard";

export const dynamic = "force-dynamic";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const { id } = await params;
  const mission = await prisma.mission.findUnique({ where: { id }, select: { status: true } });
  if (!mission) return NextResponse.json({ error: "Missão não encontrada" }, { status: 404 });
  if (["COMPLETED", "FAILED", "CANCELLED"].includes(mission.status)) {
    return NextResponse.json({ error: "A missão já foi encerrada" }, { status: 409 });
  }
  // O loop do orquestrador relê o status a cada iteração e para ao ver CANCELLED.
  await prisma.$transaction([
    prisma.mission.update({ where: { id }, data: { status: "CANCELLED" } }),
    prisma.approval.updateMany({
      where: { missionId: id, status: "PENDING" },
      data: { status: "REJECTED", decisionNote: "Missão cancelada", decidedAt: new Date() },
    }),
    prisma.event.create({ data: { missionId: id, type: "MISSION_CANCELLED", summary: "Missão cancelada pelo usuário.", data: { by: user.email } } }),
  ]);
  return NextResponse.json({ ok: true });
}
