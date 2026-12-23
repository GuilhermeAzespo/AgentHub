import { NextResponse } from "next/server";
import { getOrchestrator, runInBackground } from "@/lib/runtime";
import { isResponse, requireApiUser } from "@/auth/guard";

export const dynamic = "force-dynamic";

/** Reenfileira as tarefas que falharam/ficaram sem worker e retoma a missão. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const { id } = await params;
  try {
    const r = await getOrchestrator().requeueMission(id, user.email);
    runInBackground(id);
    return NextResponse.json({ ok: true, ...r }, { status: 202 });
  } catch (e) {
    const msg = (e as Error).message;
    return NextResponse.json({ error: msg }, { status: msg.includes("não encontrada") ? 404 : 409 });
  }
}
