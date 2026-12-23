import { NextResponse } from "next/server";
import { isResponse, requireApiUser } from "@/auth/guard";
import { getSecurityService } from "@/lib/runtime";
import { simulationMode } from "@/security/runner";
import { TargetError } from "@/security/target";

export const dynamic = "force-dynamic";

/** Só no modo simulação: cria o alvo de exemplo (app.exemplo.test), claramente marcado. Nunca um alvo real. */
export async function POST() {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  if (!(await simulationMode())) {
    return NextResponse.json({ error: "O alvo de exemplo só existe no modo simulação (perfil Simulação em Provedores de IA)." }, { status: 400 });
  }
  try {
    const t = await getSecurityService().targets.ensureDemoTarget({ email: user.email, isAdmin: user.role === "ADMIN" });
    return NextResponse.json({ id: t.id }, { status: 201 });
  } catch (e) {
    if (e instanceof TargetError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}
