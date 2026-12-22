import { NextResponse } from "next/server";
import { z } from "zod";
import { isResponse, requireApiUser } from "@/auth/guard";
import { prisma } from "@/persistence/db";
import { getSecurityService } from "@/lib/runtime";
import { refreshDeliveryAfterGate } from "@/security/delivery-guard";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("accept_risk"),
    justification: z.string().trim().min(10, "Justifique o aceite do risco (mínimo 10 caracteres).").max(2000),
    /** data de expiração (AAAA-MM-DD); o bloqueio volta depois dela */
    until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Informe a data de expiração."),
  }),
  z.object({ action: z.literal("false_positive"), justification: z.string().trim().min(10, "Justifique o falso positivo (mínimo 10 caracteres).").max(2000) }),
  z.object({ action: z.literal("reopen") }),
]);

/** Decisões do usuário sobre um achado: aceite de risco com validade, falso positivo, reabrir. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const { id } = await params;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Pedido inválido" }, { status: 400 });
  const finding = await prisma.securityFinding.findUnique({ where: { id } });
  if (!finding) return NextResponse.json({ error: "Achado não encontrado" }, { status: 404 });
  const sec = getSecurityService();
  try {
    const d = parsed.data;
    if (d.action === "accept_risk") {
      // Fim do dia escolhido, no fuso de São Paulo (UTC−3).
      const until = new Date(`${d.until}T23:59:59-03:00`);
      await sec.acceptRisk(id, { by: user.email, justification: d.justification, until });
    } else if (d.action === "false_positive") {
      await sec.markFalsePositive(id, { by: user.email, justification: d.justification });
    } else {
      await sec.reopen(id, user.email);
    }
    await refreshDeliveryAfterGate(finding.workspaceId);
    const updated = await prisma.securityFinding.findUnique({ where: { id } });
    return NextResponse.json({ status: updated?.status ?? null });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
