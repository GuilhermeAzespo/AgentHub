import { NewMissionForm } from "@/components/NewMissionForm";
import { PageHeader } from "@/components/ui";
import { listRepositories } from "@/lib/queries";
import { currentLlmConfig } from "@/providers/settings";
import { ensureLlmSettings } from "@/lib/llm-server";
import { DEFAULT_MAX_ITERATIONS } from "@/domain/types";
import { ITERATION_MEANING } from "@/orchestrator/progress";

export const dynamic = "force-dynamic";

export default async function NewMissionPage({ searchParams }: { searchParams: Promise<{ repositorio?: string }> }) {
  const sp = await searchParams;
  const repos = await listRepositories().catch(() => []);
  await ensureLlmSettings().catch(() => undefined);
  const { ceilings } = currentLlmConfig();
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="Nova missão"
        subtitle="Descreva o objetivo. Atlas e Sofia montam o plano, delegam para a equipe, Vera revisa e você recebe o resultado final. Escolha um repositório para receber código, diff, testes e pull request."
      />
      <NewMissionForm
        repositories={repos.map((r) => ({ id: r.id, name: r.name, kind: r.kind, defaultBranch: r.defaultBranch }))}
        defaultRepositoryId={repos.some((r) => r.id === sp.repositorio) ? sp.repositorio : ""}
        limits={{ maxIterations: DEFAULT_MAX_ITERATIONS, maxCalls: ceilings.maxCalls, maxCallsPerAgent: ceilings.maxCallsPerAgent, iterationMeaning: ITERATION_MEANING }}
      />
    </div>
  );
}
