import { NextResponse } from "next/server";
import { z } from "zod";
import { isResponse, requireApiAdmin } from "@/auth/guard";
import { MCP_SCOPES } from "@/mcp/keys";
import { createKey, listKeys, recentAudit } from "@/mcp/keys-store";

export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };
const ADMIN_ONLY = "Só administradores gerenciam o acesso MCP.";

export async function GET() {
  const user = await requireApiAdmin(ADMIN_ONLY);
  if (isResponse(user)) return user;
  return NextResponse.json(
    { keys: await listKeys(), audit: await recentAudit() },
    { headers: NO_STORE },
  );
}

const schema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Dê um nome para a chave (ex.: Muse leitura)")
    .max(80),
  scope: z.enum(MCP_SCOPES),
  expiresInDays: z.number().int().min(1).max(365).nullish(),
});

/** Cria a chave. A chave completa vem só nesta resposta (uma vez); o banco guarda o hash. */
export async function POST(req: Request) {
  const user = await requireApiAdmin(ADMIN_ONLY);
  if (isResponse(user)) return user;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { error: parsed.error.issues.map((i) => i.message).join("; ") },
      { status: 400 },
    );
  const created = await createKey(parsed.data, user.email);
  return NextResponse.json(created, { status: 201, headers: NO_STORE });
}
