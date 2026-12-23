import { NextResponse } from "next/server";
import { isResponse, requireApiUser } from "@/auth/guard";
import { getSecurityService } from "@/lib/runtime";
import { simulationMode } from "@/security/runner";

export const dynamic = "force-dynamic";

/** "Testar conexão": DNS, IPs, TLS e uma requisição leve e identificável (não é o teste de segurança). */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const { id } = await params;
  try {
    const r = await getSecurityService().targets.check(id, { email: user.email, isAdmin: user.role === "ADMIN" }, { simulate: await simulationMode() });
    return NextResponse.json(r);
  } catch (e) {
    console.error("[seguranca] testar conexão:", (e as Error).message);
    return NextResponse.json({ error: "Alvo não encontrado." }, { status: 404 });
  }
}
