import { NextResponse } from "next/server";
import { z } from "zod";
import { getCodeDelivery, getOrchestrator, providerInfo, runInBackground } from "@/lib/runtime";
import { prisma } from "@/persistence/db";
import { ensureLlmSettings } from "@/lib/llm-server";
import { validBranchName } from "@/code/github";
import { isResponse, requireApiUser } from "@/auth/guard";
import { DEFAULT_MAX_ITERATIONS } from "@/domain/types";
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
  // Limites sempre fechados (nunca infinito); padrões conservadores para modelos gratuitos.
  maxIterations: z.number().int().min(1).max(50).default(DEFAULT_MAX_ITERATIONS),
  maxCalls: z.number().int().min(5).max(200).optional(),
  autonomy: z.enum(["RESTRICTED", "SUPERVISED"]).default("SUPERVISED"),
  start: z.boolean().default(true),
  /** dados sensíveis: bloqueia provedores gratuitos que podem usar o conteúdo (Gemini) */
  sensitive: z.boolean().default(false),
  /** missão de desenvolvimento: repositório e branch base */
  repositoryId: z.string().trim().max(40).nullish(),
  baseBranch: z
    .string()
    .trim()
    .max(200)
    .nullish()
    .refine((v) => !v || validBranchName(v), "Nome de branch base inválido"),
});

export async function POST(req: Request) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues.map((i) => i.message).join("; ") }, { status: 400 });
  }
  try {
    await ensureLlmSettings();
    const { start, repositoryId, baseBranch, maxCalls, ...input } = parsed.data;
    const mission = await getOrchestrator().createMission({ ...input, ...(maxCalls ? { ceilings: { maxCalls } } : {}) });
    if (repositoryId) {
      try {
        await getCodeDelivery().createWorkspace({
          missionId: mission.id,
          title: mission.title,
          repositoryId,
          baseBranch,
          isSimulated: providerInfo().isMock,
        });
      } catch (e) {
        // Sem workspace a missão de código não faz sentido: desfaz e explica.
        await prisma.mission.delete({ where: { id: mission.id } }).catch(() => undefined);
        return NextResponse.json({ error: `Não foi possível preparar o workspace: ${(e as Error).message}` }, { status: 400 });
      }
    }
    if (start) runInBackground(mission.id);
    return NextResponse.json({ id: mission.id }, { status: 201 });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
