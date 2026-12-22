import { NextResponse } from "next/server";
import { z } from "zod";
import { getOrchestrator, runInBackground } from "@/lib/runtime";

export const dynamic = "force-dynamic";

const schema = z.object({
  title: z.string().trim().min(3, "Título muito curto").max(120),
  objective: z.string().trim().min(10, "Descreva melhor o objetivo").max(4000),
  context: z.string().trim().max(8000).optional().default(""),
  deadline: z
    .string()
    .nullish()
    .transform((v) => (v ? new Date(v) : null))
    .refine((d) => d === null || !Number.isNaN(d.getTime()), "Prazo inválido"),
  costLimitUsd: z.number().positive().max(10_000).default(1),
  maxIterations: z.number().int().min(1).max(200).default(20),
  autonomy: z.enum(["RESTRICTED", "SUPERVISED"]).default("SUPERVISED"),
  start: z.boolean().default(true),
});

export async function POST(req: Request) {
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
