import { NextResponse } from "next/server";
import { z } from "zod";
import { isResponse, requireApiUser } from "@/auth/guard";
import { getSecurityService } from "@/lib/runtime";
import { retryAiAnalysis } from "@/security/ai-retry";

export const dynamic = "force-dynamic";

const body = z.object({
  action: z.enum(["retry", "wait", "deterministic", "paid"]),
  note: z.string().max(500).optional(),
});

/**
 * Análise de IA pendente de uma execução de segurança:
 * - retry: "Tentar novamente agora" (respeita o breaker; nunca usa pago sem as regras de sempre);
 * - wait: aguardar o reset da cota (a fila tenta sozinha);
 * - deterministic: seguir só com a análise determinística (decisão registrada; não vira "aprovado");
 * - paid: registrar o pedido de modelo pago. NÃO liga o pago: isso continua sendo
 *   ALLOW_PAID_MODELS no servidor + orçamento + aprovação.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const { id } = await params;
  const parsed = body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json({ error: "Ação inválida." }, { status: 400 });
  const { action, note } = parsed.data;
  try {
    if (action === "retry") {
      const r = await retryAiAnalysis(id, user.email, { manual: true });
      const code =
        r.status === "not_found"
          ? 404
          : r.status === "busy" || r.status === "running"
            ? 409
            : r.status === "not_pending" || r.status === "superseded"
              ? 400
              : 200;
      return NextResponse.json(
        { ...r, nextRetryAt: r.nextRetryAt?.toISOString() ?? null },
        { status: code },
      );
    }
    const sec = getSecurityService();
    const r = await sec.decideAi(
      id,
      action === "paid" ? "paid_requested" : action,
      user.email,
      note ?? null,
    );
    if (action === "deterministic")
      await sec
        .generateReport(
          id,
          `${user.email} (decisão: só análise determinística)`,
        )
        .catch(() => undefined);
    return NextResponse.json({
      ok: true,
      status: r.status,
      nextRetryAt: r.nextRetryAt?.toISOString() ?? null,
      message:
        action === "paid"
          ? "Pedido registrado. O modelo pago continua desligado (ALLOW_PAID_MODELS=false, orçamento zero): nada foi gasto. Ligar o pago é decisão do administrador no servidor."
          : action === "deterministic"
            ? "Decisão registrada: a execução fica como concluída só com a análise determinística. Novo PDF gerado."
            : "Decisão registrada: a fila tenta de novo depois do reset.",
    });
  } catch (e) {
    const msg = (e as Error).message;
    return NextResponse.json(
      {
        error: /pendente|rodando/.test(msg) ? msg : "Execução não encontrada.",
      },
      { status: 400 },
    );
  }
}
