import { NextResponse } from "next/server";
import { z } from "zod";
import { getOrchestrator, runInBackground } from "@/lib/runtime";
import { isResponse, requireApiUser } from "@/auth/guard";
import { addDays, parseISO, todayISO } from "@/components/form/date-utils";

export const dynamic = "force-dynamic";

const schema = z.object({
  title: z.string().trim().min(3, "Título muito curto").max(120),
  objective: z.string().trim().min(10, "Descreva melhor o objetivo").max(4000),
  context: z.string().trim().max(8000).optional().default(""),
  deadline: z
    .string()
    .nullish()
    .refine((v) => !v || parseISO(v) !== null, "Prazo inválido")
    // Prazo não pode estar no passado (1 dia de tolerância por fuso horário).
    .refine((v) => !v || v >= addDays(todayISO(process.env.APP_TIMEZONE || "America/Sao_Paulo"), -1), "O prazo não pode ser no passado")
    .transform((v) => (v ? new Date(`${v}T23:59:59.000Z`) : null)),
  costLimitUsd: z.number().positive().max(10_000).default(1),
  maxIterations: z.number().int().min(1).max(200).default(20),
  autonomy: z.enum(["RESTRICTED", "SUPERVISED"]).default("SUPERVISED"),
  start: z.boolean().default(true),
});

export async function POST(req: Request) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues.map((i) => i.message).join("; ") }, { status: 400 });
  }
  try {
    const { start, ...input } = parsed.data;
    const mission = await getOrchestrator().createMission(input);
    if (start) runInBackground(mission.id);
    return NextResponse.json({ id: mission.id }, { status: 201 });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
