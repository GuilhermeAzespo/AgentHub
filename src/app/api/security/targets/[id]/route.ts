import { NextResponse } from "next/server";
import { isResponse, requireApiUser } from "@/auth/guard";
import { getSecurityService } from "@/lib/runtime";
import { TargetError } from "@/security/target";
import { updateTargetSchema } from "@/security/target-schema";

export const dynamic = "force-dynamic";

/** Edita o alvo (mudar host/porta zera a autorização) ou liga/desliga. */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const { id } = await params;
  const parsed = updateTargetSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Dados inválidos." }, { status: 400 });
  const actor = { email: user.email, isAdmin: user.role === "ADMIN" };
  const targets = getSecurityService().targets;
  try {
    const { enabled, ...rest } = parsed.data;
    if (enabled !== undefined && Object.keys(rest).length === 0) {
      const t = await targets.setEnabled(id, enabled, actor);
      return NextResponse.json({ id: t.id, enabled: t.enabled });
    }
    const t = await targets.update(id, { ...rest, port: rest.port ?? undefined, maxRps: rest.maxRps ?? undefined, maxConcurrency: rest.maxConcurrency ?? undefined, maxDurationMin: rest.maxDurationMin ?? undefined }, actor);
    return NextResponse.json({ id: t.id, url: t.url, authorizationReset: !t.authorizedBy });
  } catch (e) {
    if (e instanceof TargetError) return NextResponse.json({ error: e.message }, { status: 400 });
    return NextResponse.json({ error: "Alvo não encontrado." }, { status: 404 });
  }
}

/** Arquiva o alvo (nunca apaga: execuções, achados e auditoria continuam). */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const { id } = await params;
  try {
    await getSecurityService().targets.archive(id, { email: user.email, isAdmin: user.role === "ADMIN" });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Alvo não encontrado." }, { status: 404 });
  }
}
