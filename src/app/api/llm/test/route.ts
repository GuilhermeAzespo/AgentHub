import { NextResponse } from "next/server";
import { z } from "zod";
import { isResponse, requireApiAdmin } from "@/auth/guard";
import { ALL_PROVIDERS, type ProviderId } from "@/providers/catalog";
import { testConnection } from "@/lib/llm-jobs";

export const dynamic = "force-dynamic";

const schema = z.object({ provider: z.enum(ALL_PROVIDERS as [string, ...string[]]) });

/** "Testar conexão": uma chamada mínima (consome um pouco de cota). */
export async function POST(req: Request) {
  const user = await requireApiAdmin();
  if (isResponse(user)) return user;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Provedor inválido" }, { status: 400 });
  const r = await testConnection(parsed.data.provider as ProviderId, user.email);
  return NextResponse.json(r, { status: 200 });
}
