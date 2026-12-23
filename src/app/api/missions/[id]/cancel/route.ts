import { NextResponse } from "next/server";
import { getOrchestrator } from "@/lib/runtime";
import { isResponse, requireApiUser } from "@/auth/guard";

export const dynamic = "force-dynamic";

/** Cancela a missão: recusa as pendências e fecha as tarefas abertas (nada fica "A fazer" para sempre). */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const { id } = await params;
  try {
    await getOrchestrator().cancelMission(id, user.email);
    return NextResponse.json({ ok: true });
  } catch (e) {
    const msg = (e as Error).message;
    return NextResponse.json({ error: msg }, { status: msg.includes("não encontrada") ? 404 : 409 });
  }
}
