import { NextResponse } from "next/server";
import { z } from "zod";
import { getOrchestrator, runInBackground } from "@/lib/runtime";
import { isResponse, requireApiUser } from "@/auth/guard";
import { prepareSecurityFix, releaseCheckAfterMerge } from "@/security/delivery-guard";

export const dynamic = "force-dynamic";

const schema = z.object({
  decision: z.enum(["APPROVED", "REJECTED"]),
  note: z.string().max(1000).optional(),
  /** entregas de código: merge | changes | reject, e aceite do risco */
  action: z.enum(["merge", "changes", "reject"]).optional(),
  acceptRisk: z.boolean().optional(),
  /** aprovações de limite: qual opção fechada liberar */
  option: z.enum(["small", "large"]).optional(),
});

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const { id } = await params;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Decisão inválida" }, { status: 400 });
  try {
    const { decision, note, action, acceptRisk, option } = parsed.data;
    await prepareSecurityFix(id, decision);
    const result = await getOrchestrator().decideApproval(id, decision, note, user.email, { action, acceptRisk, option });
    if (result.resume) runInBackground(result.mission.id);
    if (result.approval.kind === "MERGE" && result.approval.status === "APPROVED") await releaseCheckAfterMerge(result.mission.id);
    return NextResponse.json({ status: result.approval.status, missionStatus: result.mission.status, resumed: result.resume });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 409 });
  }
}
