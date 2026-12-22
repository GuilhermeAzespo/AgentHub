// Guardas de acesso. O middleware só verifica se o cookie existe (roda no Edge,
// sem banco); a validação de verdade da sessão acontece aqui, no servidor.
import { redirect } from "next/navigation";
import { NextResponse } from "next/server";
import { getSessionUser, type SessionUser } from "./session";

/** Para server components/layouts: redireciona para /login se não houver sessão válida. */
export async function requireUser(): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  return user;
}

/** Para rotas de API: devolve o usuário ou uma resposta 401 pronta. */
export async function requireApiUser(): Promise<SessionUser | NextResponse> {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Sessão expirada. Entre novamente." }, { status: 401 });
  return user;
}

export function isResponse(v: unknown): v is NextResponse {
  return v instanceof NextResponse;
}
