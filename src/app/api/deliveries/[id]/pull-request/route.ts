import { NextResponse } from "next/server";
import { z } from "zod";
import { isResponse, requireApiUser } from "@/auth/guard";
import { getCodeDelivery } from "@/lib/runtime";

export const dynamic = "force-dynamic";

const schema = z.object({ action: z.enum(["open", "refresh"]) });

/** Abre o PR no GitHub a partir da branch da missão, ou atualiza status e checks. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const { id } = await params;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Ação inválida" }, { status: 400 });
  try {
    const d = getCodeDelivery();
    const pr = parsed.data.action === "open" ? await d.openPullRequest(id) : await d.refreshPullRequest(id);
    return NextResponse.json({ number: pr?.number ?? null, url: pr?.url ?? null, status: pr?.status ?? null });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
