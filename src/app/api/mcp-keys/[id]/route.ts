import { NextResponse } from "next/server";
import { isResponse, requireApiAdmin } from "@/auth/guard";
import { revokeKey } from "@/mcp/keys-store";

export const dynamic = "force-dynamic";

/** Revoga a chave: vale na próxima requisição (a chave é conferida no banco a cada chamada). */
export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await requireApiAdmin(
    "Só administradores gerenciam o acesso MCP.",
  );
  if (isResponse(user)) return user;
  const { id } = await params;
  try {
    const k = await revokeKey(id, user.email);
    return NextResponse.json(
      { id: k.id, revokedAt: k.revokedAt },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 404 });
  }
}
