import { NextResponse } from "next/server";
import { isResponse, requireApiUser } from "@/auth/guard";
import { checkPath } from "@/code/paths";
import { getCodeDelivery } from "@/lib/runtime";

export const dynamic = "force-dynamic";

/** Conteúdo atual (somente leitura) de um arquivo do workspace. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const { id } = await params;
  const rel = new URL(req.url).searchParams.get("path") ?? "";
  const check = checkPath(rel);
  if (!check.ok) return NextResponse.json({ error: check.reason }, { status: 400 });
  try {
    const { content } = await getCodeDelivery().readFile(id, rel);
    if (content === null) return NextResponse.json({ error: "Arquivo não encontrado" }, { status: 404 });
    if (content.length > 400_000) return NextResponse.json({ content: content.slice(0, 400_000), truncated: true });
    return NextResponse.json({ content, truncated: false });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
