import { NextResponse } from "next/server";
import { z } from "zod";
import { isResponse, requireApiUser } from "@/auth/guard";
import { prisma } from "@/persistence/db";
import { isScanRunning, runSecurityScan } from "@/security/runner";
import { refreshDeliveryAfterGate } from "@/security/delivery-guard";

export const dynamic = "force-dynamic";

const schema = z
  .object({
    /** projeto (testes regulares/manual) ou entrega (workspace) */
    repositoryId: z.string().min(1).optional(),
    workspaceId: z.string().min(1).optional(),
    kind: z.enum(["MANUAL", "RELEASE"]).default("MANUAL"),
  })
  .refine((v) => !!v.repositoryId !== !!v.workspaceId, "Informe o projeto ou a entrega.");

/** "Rodar testes de segurança agora" (por projeto ou por entrega) e checagem de release. */
export async function POST(req: Request) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Pedido inválido" }, { status: 400 });
  const { repositoryId, workspaceId, kind } = parsed.data;

  let missionId: string | null = null;
  if (workspaceId) {
    const ws = await prisma.missionWorkspace.findUnique({ where: { id: workspaceId } });
    if (!ws) return NextResponse.json({ error: "Entrega não encontrada" }, { status: 404 });
    if (isScanRunning(`ws:${ws.id}`)) return NextResponse.json({ error: "Já há um teste de segurança rodando nesta entrega." }, { status: 409 });
    missionId = ws.missionId;
  } else {
    const repo = await prisma.repository.findUnique({ where: { id: repositoryId! } });
    if (!repo) return NextResponse.json({ error: "Projeto não encontrado" }, { status: 404 });
    if (isScanRunning(`repo:${repo.id}`)) return NextResponse.json({ error: "Já há um teste de segurança rodando neste projeto." }, { status: 409 });
  }

  // Roda em segundo plano; a tela acompanha pelo histórico.
  void runSecurityScan({ kind, trigger: kind === "RELEASE" ? "release" : "manual", repositoryId: repositoryId ?? null, missionId, actor: user.email })
    .then(() => refreshDeliveryAfterGate(workspaceId ?? null))
    .catch((e) => console.error("[seguranca] rodar agora:", (e as Error).message));
  return NextResponse.json({ started: true }, { status: 202 });
}
