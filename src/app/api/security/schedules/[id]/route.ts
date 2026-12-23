import { NextResponse } from "next/server";
import { z } from "zod";
import { isResponse, requireApiUser } from "@/auth/guard";
import { getSecurityService } from "@/lib/runtime";

export const dynamic = "force-dynamic";

const schema = z.object({
  enabled: z.boolean().optional(),
  hour: z.number().int().min(0).max(23).optional(),
  minute: z.number().int().min(0).max(59).optional(),
  weekday: z.number().int().min(0).max(6).nullable().optional(),
  monthDay: z.number().int().min(1).max(28).nullable().optional(),
  /** alvo da rotina (null = só código) */
  targetId: z.string().min(1).nullable().optional(),
});

/** Ajusta frequência/horário de um teste regular (fuso America/Sao_Paulo). */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const { id } = await params;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Agenda inválida" }, { status: 400 });
  try {
    const s = await getSecurityService().updateSchedule(id, parsed.data);
    return NextResponse.json({ nextRunAt: s.nextRunAt, enabled: s.enabled });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
