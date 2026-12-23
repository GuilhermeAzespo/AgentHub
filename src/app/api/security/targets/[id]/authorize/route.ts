import { NextResponse } from "next/server";
import { isResponse, requireApiAdmin, requireApiUser } from "@/auth/guard";
import { getSecurityService } from "@/lib/runtime";
import { TargetError } from "@/security/target";
import { authorizationSchema } from "@/security/target-schema";

export const dynamic = "force-dynamic";

/**
 * POST { authorizedBy, authorizedAt, expiresAt, note }: registra/renova a autorização.
 * POST { confirmInternal: true }: administrador confirma um alvo interno/privado.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await req.json().catch(() => null);
  const targets = getSecurityService().targets;
  try {
    if (body && body.confirmInternal === true) {
      const admin = await requireApiAdmin("Só um administrador confirma alvo interno.");
      if (isResponse(admin)) return admin;
      await targets.confirmInternal(id, { email: admin.email, isAdmin: true });
      return NextResponse.json({ ok: true });
    }
    const user = await requireApiUser();
    if (isResponse(user)) return user;
    const parsed = authorizationSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Autorização inválida." }, { status: 400 });
    const t = await targets.authorize(id, parsed.data, { email: user.email, isAdmin: user.role === "ADMIN" });
    return NextResponse.json({ ok: true, expiresAt: t.authorizationExpiresAt });
  } catch (e) {
    if (e instanceof TargetError) return NextResponse.json({ error: e.message }, { status: 400 });
    return NextResponse.json({ error: "Alvo não encontrado." }, { status: 404 });
  }
}
