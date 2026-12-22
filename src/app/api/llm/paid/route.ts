import { NextResponse } from "next/server";
import { z } from "zod";
import { isResponse, requireApiAdmin } from "@/auth/guard";
import { prisma } from "@/persistence/db";
import { currentLlmConfig } from "@/providers/settings";
import { ensureLlmSettings, saveStoredSettings } from "@/lib/llm-server";

export const dynamic = "force-dynamic";

const schema = z.object({ action: z.enum(["approve", "revoke"]), confirm: z.literal("ATIVAR PAGO").optional() });

/**
 * Primeira ativação do perfil pago: exige ALLOW_PAID_MODELS=true no servidor,
 * orçamento por missão > 0 e a confirmação digitada do administrador.
 */
export async function POST(req: Request) {
  const user = await requireApiAdmin();
  if (isResponse(user)) return user;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Pedido inválido" }, { status: 400 });
  await ensureLlmSettings(true);
  const cfg = currentLlmConfig();
  if (parsed.data.action === "revoke") {
    await saveStoredSettings({ paidApproval: null, profile: "free" }, user.email);
    await prisma.event.create({ data: { type: "LLM_PAID_REVOKED", summary: `${user.email} desligou o perfil pago.` } });
    return NextResponse.json({ ok: true });
  }
  if (!cfg.allowPaid) {
    await prisma.event.create({ data: { type: "LLM_PAID_BLOCKED", summary: `${user.email} tentou ativar o perfil pago com ALLOW_PAID_MODELS=false (bloqueado).` } });
    return NextResponse.json({ error: "Bloqueado: ALLOW_PAID_MODELS=false no servidor. Ligue a variável no Easypanel para poder ativar." }, { status: 409 });
  }
  if (!(cfg.paidBudgetUsdPerMission > 0)) return NextResponse.json({ error: "Defina um orçamento por missão maior que zero antes de ativar." }, { status: 409 });
  if (parsed.data.confirm !== "ATIVAR PAGO") return NextResponse.json({ error: 'Digite "ATIVAR PAGO" para confirmar.' }, { status: 400 });
  await saveStoredSettings({ paidApproval: { by: user.email, at: new Date().toISOString() } }, user.email);
  await prisma.event.create({ data: { type: "LLM_PAID_APPROVED", summary: `${user.email} aprovou a primeira ativação do perfil pago (orçamento US$ ${cfg.paidBudgetUsdPerMission.toFixed(2)} por missão).` } });
  return NextResponse.json({ ok: true });
}
