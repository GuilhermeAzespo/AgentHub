import { NextResponse } from "next/server";
import { isResponse, requireApiUser } from "@/auth/guard";
import { prisma } from "@/persistence/db";
import { getCodeDelivery, getOrchestrator, providerInfo, runInBackground } from "@/lib/runtime";
import { DEMO_COMMANDS } from "@/code/mock-code";
import { ensureLlmSettings } from "@/lib/llm-server";

export const dynamic = "force-dynamic";

/** Modo simulação: cria e roda uma missão de código de exemplo, sem API nem GitHub. */
export async function POST() {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  await ensureLlmSettings();
  if (!providerInfo().isMock) {
    return NextResponse.json({ error: "A entrega de exemplo só existe no modo simulação (perfil Simulação em Provedores de IA, ou LLM_PROFILE=mock)." }, { status: 400 });
  }
  const repo =
    (await prisma.repository.findFirst({ where: { isDemo: true } })) ??
    (await prisma.repository.create({
      data: {
        kind: "NEW_PROJECT",
        name: "Projeto de exemplo (simulação)",
        description: "Criado pelo modo simulação para demonstrar a entrega de código.",
        commands: DEMO_COMMANDS,
        isDemo: true,
      },
    }));
  const mission = await getOrchestrator().createMission({
    title: "Landing page de lançamento",
    objective: "Criar a landing page de lançamento com formulário de lista de espera, validação testada e métricas de conversão.",
    context: "Entrega de exemplo do modo simulação: nada é publicado e nenhuma IA é chamada.",
    autonomy: "SUPERVISED",
    costLimitUsd: 1,
  });
  await getCodeDelivery().createWorkspace({ missionId: mission.id, title: mission.title, repositoryId: repo.id, isSimulated: true });
  runInBackground(mission.id);
  return NextResponse.json({ id: mission.id }, { status: 201 });
}
