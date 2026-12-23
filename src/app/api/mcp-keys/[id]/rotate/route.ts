import { NextResponse } from "next/server";
import { isResponse, requireApiAdmin } from "@/auth/guard";
import { rotateKey } from "@/mcp/keys-store";

export const dynamic = "force-dynamic";

/** Gira a chave: devolve a nova (uma vez) e revoga a antiga na hora. */
export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await requireApiAdmin(
    "Só administradores gerenciam o acesso MCP.",
  );
  if (isResponse(user)) return user;
  const { id } = await params;
  try {
    const created = await rotateKey(id, user.email);
    return NextResponse.json(created, {
      status: 201,
      headers: { "cache-control": "no-store" },
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
