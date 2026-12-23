import { NextResponse } from "next/server";
import { z } from "zod";
import { isResponse, requireApiUser } from "@/auth/guard";
import { prisma } from "@/persistence/db";

export const dynamic = "force-dynamic";

const schema = z.object({ name: z.string().trim().min(2, "Informe o nome da empresa (mín. 2 caracteres).").max(120) });

/** Define a empresa do projeto (aparece no card, na confirmação e no relatório). */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const { id } = await params;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Dados inválidos." }, { status: 400 });
  const repo = await prisma.repository.findUnique({ where: { id }, select: { id: true, name: true, isDemo: true } });
  if (!repo) return NextResponse.json({ error: "Projeto não encontrado." }, { status: 404 });
  if (repo.isDemo) return NextResponse.json({ error: "O projeto de exemplo usa a empresa de exemplo." }, { status: 400 });
  const company = await prisma.company.upsert({ where: { name: parsed.data.name }, create: { name: parsed.data.name }, update: {} });
  await prisma.repository.update({ where: { id: repo.id }, data: { companyId: company.id } });
  await prisma.event.create({ data: { type: "PROJECT_COMPANY_SET", summary: `${user.email} definiu a empresa de "${repo.name}" como ${company.name}.` } });
  return NextResponse.json({ ok: true, company: company.name });
}