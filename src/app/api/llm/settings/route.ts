import { NextResponse } from "next/server";
import { z } from "zod";
import { isResponse, requireApiAdmin } from "@/auth/guard";
import { prisma } from "@/persistence/db";
import { ALL_PROVIDERS, FREE_PROVIDERS, PAID_PROVIDERS } from "@/providers/catalog";
import { saveStoredSettings } from "@/lib/llm-server";
import type { StoredLlmSettings } from "@/providers/settings";

export const dynamic = "force-dynamic";

const modelName = z.string().trim().min(1).max(120).regex(/^[\w./:@+-]+$/, "Nome de modelo inválido");
const freeId = z.enum(FREE_PROVIDERS as [string, ...string[]]);
const routeEntry = z.tuple([freeId, z.enum(["main", "fast"])]);
const slug = z.string().regex(/^[a-z0-9_-]{1,40}$/);

const schema = z.object({
  profile: z.enum(["mock", "free", "paid"]).nullable().optional(),
  models: z.record(z.enum(ALL_PROVIDERS as [string, ...string[]]), z.object({ main: modelName.optional(), fast: modelName.optional() })).optional(),
  routing: z.record(slug, z.array(routeEntry).min(1).max(4)).optional(),
  paidRouting: z.record(slug, z.object({ provider: z.enum(PAID_PROVIDERS as [string, ...string[]]), model: modelName }).nullable()).optional(),
  rates: z.record(z.enum(ALL_PROVIDERS as [string, ...string[]]), z.object({ rpm: z.number().int().min(1).max(10_000), concurrency: z.number().int().min(1).max(64) })).optional(),
  ceilings: z
    .object({
      maxCalls: z.number().int().min(1).max(10_000),
      maxCallsPerAgent: z.number().int().min(1).max(10_000),
      maxInputTokens: z.number().int().min(1_000).max(50_000_000),
      maxOutputTokens: z.number().int().min(500).max(10_000_000),
      maxMinutes: z.number().int().min(1).max(24 * 60),
    })
    .partial()
    .optional(),
  maxInputChars: z.number().int().min(2_000).max(400_000).optional(),
  callTimeoutMs: z.number().int().min(5_000).max(600_000).optional(),
  paidBudgetUsdPerMission: z.number().min(0).max(10_000).optional(),
  prices: z.record(modelName, z.object({ inputPerMTok: z.number().min(0).max(1_000), outputPerMTok: z.number().min(0).max(1_000) })).optional(),
});

/** Salva os ajustes da tela Provedores de IA (nunca recebe nem devolve chaves). */
export async function POST(req: Request) {
  const user = await requireApiAdmin();
  if (isResponse(user)) return user;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Configuração inválida" }, { status: 400 });
  const patch = parsed.data as StoredLlmSettings;
  // Trocar o perfil para pago não aprova nada: a 1ª ativação tem botão próprio.
  await saveStoredSettings(patch, user.email);
  await prisma.event.create({ data: { type: "LLM_SETTINGS_CHANGED", summary: `${user.email} alterou os provedores de IA (${Object.keys(patch).join(", ")}).` } });
  return NextResponse.json({ ok: true });
}
