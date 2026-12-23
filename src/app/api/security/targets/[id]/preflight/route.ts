import { NextResponse } from "next/server";
import { isResponse, requireApiUser } from "@/auth/guard";
import { getSecurityService } from "@/lib/runtime";
import { simulationMode } from "@/security/runner";

export const dynamic = "force-dynamic";

/** Dados da confirmação antes de rodar: alvo, IPs agora, autorização, o que roda em cada perfil e o que bloqueia. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const { id } = await params;
  try {
    return NextResponse.json(await getSecurityService().targets.preflight(id, { simulate: await simulationMode() }), { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Alvo não encontrado." }, { status: 404 });
  }
}
