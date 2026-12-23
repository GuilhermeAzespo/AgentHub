import { NextResponse } from "next/server";
import { isResponse, requireApiUser } from "@/auth/guard";
import { getSecurityService } from "@/lib/runtime";
import { TargetError } from "@/security/target";
import { createTargetSchema } from "@/security/target-schema";

export const dynamic = "force-dynamic";

/** Cadastra um alvo (DNS/FQDN, IP ou URL) com escopo, limites e, opcionalmente, a autorização. */
export async function POST(req: Request) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const parsed = createTargetSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Dados do alvo inválidos." }, { status: 400 });
  try {
    const t = await getSecurityService().targets.create(
      { ...parsed.data, port: parsed.data.port ?? null, maxRps: parsed.data.maxRps ?? null, maxConcurrency: parsed.data.maxConcurrency ?? null, maxDurationMin: parsed.data.maxDurationMin ?? null },
      { email: user.email, isAdmin: user.role === "ADMIN" },
    );
    return NextResponse.json({ id: t.id, url: t.url }, { status: 201 });
  } catch (e) {
    if (e instanceof TargetError) return NextResponse.json({ error: e.message }, { status: 400 });
    console.error("[seguranca] cadastrar alvo:", (e as Error).message);
    return NextResponse.json({ error: "Não foi possível cadastrar o alvo." }, { status: 500 });
  }
}
