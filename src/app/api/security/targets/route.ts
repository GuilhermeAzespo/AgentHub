import { NextResponse } from "next/server";
import { z } from "zod";
import { isResponse, requireApiUser } from "@/auth/guard";
import { getSecurityService } from "@/lib/runtime";

export const dynamic = "force-dynamic";

const schema = z.object({
  repositoryId: z.string().min(1),
  url: z.string().trim().min(8).max(500),
  label: z.string().trim().max(120).default(""),
});

/** Autoriza um alvo para testes dinâmicos (preview/homologação do próprio projeto). */
export async function POST(req: Request) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Informe o projeto e a URL do alvo." }, { status: 400 });
  try {
    const t = await getSecurityService().addTarget({ ...parsed.data, by: user.email });
    return NextResponse.json({ id: t.id }, { status: 201 });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
