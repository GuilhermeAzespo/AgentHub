import { NextResponse } from "next/server";
import { z } from "zod";
import { isResponse, requireApiAdmin } from "@/auth/guard";
import { prisma } from "@/persistence/db";
import { ALL_PROVIDERS, PROVIDERS, type ProviderId } from "@/providers/catalog";
import { sharedRegistry } from "@/providers/control";
import { saveProviderKey } from "@/lib/llm-server";
import { validateModels } from "@/lib/llm-jobs";

export const dynamic = "force-dynamic";

const provider = z.enum(ALL_PROVIDERS as [string, ...string[]]);
const saveSchema = z.object({
  provider,
  // Só caracteres de chave: evita colar texto/aspas por engano.
  key: z.string().trim().min(10, "Chave curta demais").max(400).regex(/^[\x21-\x7E]+$/, "A chave tem caracteres inválidos (espaços ou acentos)"),
});
const removeSchema = z.object({ provider });

/** Grava a chave cifrada no servidor. A resposta nunca contém a chave. */
export async function POST(req: Request) {
  const user = await requireApiAdmin();
  if (isResponse(user)) return user;
  const parsed = saveSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Pedido inválido" }, { status: 400 });
  const id = parsed.data.provider as ProviderId;
  await saveProviderKey(id, parsed.data.key, user.email);
  sharedRegistry().release(id);
  sharedRegistry().cache.clear();
  await prisma.event.create({ data: { type: "LLM_KEY_SAVED", summary: `${user.email} configurou a chave de ${PROVIDERS[id].name}.` } });
  // Confere os modelos na lista do provedor (não gasta cota de geração).
  const models = PROVIDERS[id].kind === "free" ? await validateModels(id).catch(() => null) : null;
  return NextResponse.json({ ok: true, configured: true, models });
}

export async function DELETE(req: Request) {
  const user = await requireApiAdmin();
  if (isResponse(user)) return user;
  const parsed = removeSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Pedido inválido" }, { status: 400 });
  const id = parsed.data.provider as ProviderId;
  await saveProviderKey(id, null, user.email);
  sharedRegistry().cache.clear();
  await prisma.event.create({ data: { type: "LLM_KEY_REMOVED", summary: `${user.email} removeu a chave de ${PROVIDERS[id].name} salva no painel.` } });
  return NextResponse.json({ ok: true });
}
