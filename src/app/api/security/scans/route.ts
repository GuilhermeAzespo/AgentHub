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
    /** rápida | completa | release | só código */
    profile: z.enum(["quick", "full", "release", "code"]).optional(),
    /** alvo DNS/FQDN, IP ou URL (obrigatório para teste dinâmico) */
    targetId: z.string().min(1).nullish(),
  })
  .refine((v) => !!v.repositoryId !== !!v.workspaceId, "Informe o projeto ou a entrega.");

/** "Rodar testes de segurança agora" / "Checagem de release": devolve o id da execução para acompanhar o progresso. */
export async function POST(req: Request) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Pedido inválido" }, { status: 400 });
  const { repositoryId, workspaceId, kind, targetId } = parsed.data;
  const profile = parsed.data.profile ?? (kind === "RELEASE" ? "release" : workspaceId ? "full" : targetId ? "full" : "code");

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
    // Nenhum teste dinâmico sem alvo selecionado: perfis dinâmicos exigem alvo; "só código" continua possível.
    if (profile !== "code" && !targetId) {
      return NextResponse.json({ error: "Selecione o alvo (DNS/FQDN, IP ou URL) para a checagem rápida, completa ou de release, ou escolha “Somente código/repositório”." }, { status: 400 });
    }
  }

  // Roda em segundo plano; responde assim que a execução é criada (a tela abre o progresso).
  try {
    const scanId = await new Promise<string>((resolve, reject) => {
      runSecurityScan({ kind, trigger: kind === "RELEASE" ? "release" : "manual", repositoryId: repositoryId ?? null, missionId, actor: user.email, targetId: targetId ?? null, profile, onCreated: resolve })
        .then(() => refreshDeliveryAfterGate(workspaceId ?? null))
        .catch((e) => reject(e));
    });
    return NextResponse.json({ started: true, scanId }, { status: 202 });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
