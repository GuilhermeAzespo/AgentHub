import { NextResponse } from "next/server";
import { z } from "zod";
import { isResponse, requireApiUser } from "@/auth/guard";
import { prisma } from "@/persistence/db";
import { parseAllowedCommand } from "@/code/commands";

export const dynamic = "force-dynamic";

const patchSchema = z.object({ commands: z.array(z.string()).max(10) });

/** Atualiza a lista de comandos permitidos (teste/build). */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const { id } = await params;
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Dados inválidos" }, { status: 400 });
  const commands = parsed.data.commands.map((c) => c.trim()).filter(Boolean);
  for (const c of commands) {
    const check = parseAllowedCommand(c);
    if (!check.ok) return NextResponse.json({ error: `Comando "${c}" recusado: ${check.reason}` }, { status: 400 });
  }
  await prisma.repository.update({ where: { id }, data: { commands } });
  return NextResponse.json({ ok: true });
}

/** Remove o repositório (só se nenhuma missão o usa). */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const { id } = await params;
  const used = await prisma.missionWorkspace.count({ where: { repositoryId: id } });
  if (used > 0) return NextResponse.json({ error: "Há missões usando este repositório; ele não pode ser removido." }, { status: 409 });
  await prisma.repository.delete({ where: { id } }).catch(() => undefined);
  return NextResponse.json({ ok: true });
}
