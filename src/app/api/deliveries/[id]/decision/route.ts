import { NextResponse } from "next/server";
import { z } from "zod";
import { isResponse, requireApiUser } from "@/auth/guard";
import { getOrchestrator, runInBackground } from "@/lib/runtime";
import { prisma } from "@/persistence/db";
import { releaseCheckAfterMerge } from "@/security/delivery-guard";

export const dynamic = "force-dynamic";

const schema = z.object({
  action: z.enum(["merge", "changes", "reject"]),
  note: z.string().max(2000).optional(),
  acceptRisk: z.boolean().optional(),
});

/** Aprovar e mesclar | Pedir ajustes | Rejeitar entrega (id = workspace). */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const { id } = await params;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Decisão inválida" }, { status: 400 });
  const ws = await prisma.missionWorkspace.findUnique({ where: { id } });
  if (!ws) return NextResponse.json({ error: "Entrega não encontrada" }, { status: 404 });
  const approval = await prisma.approval.findFirst({ where: { missionId: ws.missionId, kind: "MERGE", status: "PENDING" } });
  if (!approval) return NextResponse.json({ error: "Não há entrega aguardando sua decisão." }, { status: 409 });
  const { action, note, acceptRisk } = parsed.data;
  try {
    const r = await getOrchestrator().decideApproval(approval.id, action === "merge" ? "APPROVED" : "REJECTED", note, user.email, { action, acceptRisk });
    if (r.resume) runInBackground(r.mission.id);
    if (action === "merge") await releaseCheckAfterMerge(r.mission.id);
    return NextResponse.json({ missionStatus: r.mission.status, resumed: r.resume });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 409 });
  }
}
