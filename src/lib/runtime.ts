// Composição do orquestrador para o servidor (Prisma + provedores de IA).
// Usar somente em código de servidor (rotas de API e server components).
import { isMissionRunning, localRunningCount, Orchestrator } from "@/orchestrator/engine";
import { canSeeWorkspace, enqueueMission, workerConfig } from "@/cluster/queue";
import { PrismaStore } from "@/persistence/prisma-store";
import { prisma } from "@/persistence/db";
import { createProvider, providerStatus, type ProviderStatus } from "@/providers";
import type { LLMProvider } from "@/providers/types";
import { currentLlmConfig } from "@/providers/settings";
import { PrismaCodeDelivery } from "@/code/delivery";
import { PrismaSecurity } from "@/security/service";
import { ensureLlmSettings, paidSpentUsd, prismaCallLogger } from "@/lib/llm-server";

export function getCodeDelivery(): PrismaCodeDelivery {
  return new PrismaCodeDelivery(prisma);
}

export function getSecurityService(): PrismaSecurity {
  return new PrismaSecurity(prisma, getCodeDelivery());
}

/** Provedor do perfil atual (mock | free | paid), registrando cada chamada. */
export function serverProvider(): LLMProvider {
  return createProvider(process.env, { logger: prismaCallLogger, paidSpentUsd });
}

export function getOrchestrator(): Orchestrator {
  const code = getCodeDelivery();
  const cfg = currentLlmConfig();
  return new Orchestrator(
    new PrismaStore(prisma),
    serverProvider(),
    { taskTimeoutMs: Number(process.env.TASK_TIMEOUT_MS) || 60_000, defaultCeilings: cfg.ceilings },
    code,
    new PrismaSecurity(prisma, code),
  );
}

/** Missões que este processo está começando (entre a decisão e o runMission). */
const gs = globalThis as unknown as { __agenthubStarting?: Set<string> };
const starting = (gs.__agenthubStarting ??= new Set<string>());

/** Missões em execução neste processo, contando as que estão começando. */
export function localLoad(): number {
  return localRunningCount() + [...starting].filter((id) => !isMissionRunning(id)).length;
}

/** Roda a missão neste processo, em segundo plano (a reivindicação no banco decide se é mesmo deste host). */
export function startHere(missionId: string): void {
  if (starting.has(missionId) || isMissionRunning(missionId)) return;
  starting.add(missionId);
  void ensureLlmSettings()
    .then(() => {
      const p = getOrchestrator().runMission(missionId);
      starting.delete(missionId);
      return p;
    })
    .catch((err) => console.error(`[orquestrador] missão ${missionId} falhou:`, err))
    .finally(() => starting.delete(missionId));
}

/**
 * Põe a missão na fila entre hosts e tenta rodar já neste processo (a resposta
 * HTTP volta na hora e a tela acompanha por polling). Se este host não pode
 * (worker desligado, sem capacidade, ou não enxerga os arquivos do workspace),
 * outro host com worker ligado pega da fila em poucos segundos.
 * opts.byUser: decisão sua (iniciar, retomar, aprovar) zera as retomadas automáticas.
 */
export function runInBackground(missionId: string, opts: { byUser?: boolean } = {}): void {
  void (async () => {
    const queued = await enqueueMission(prisma, missionId, { resetRecoveries: opts.byUser !== false });
    if (!queued) return; // encerrada
    const cfg = workerConfig();
    if (!cfg.enabled) return;
    if (!isMissionRunning(missionId) && localLoad() >= cfg.concurrency) return;
    const ws = await prisma.missionWorkspace.findUnique({ where: { missionId }, select: { id: true } });
    if (!(await canSeeWorkspace(ws?.id ?? null))) return;
    startHere(missionId);
  })().catch((err) => console.error(`[orquestrador] missão ${missionId}: não foi possível pôr na fila:`, err));
}

/** Perfil atual para a interface (selo, avisos). */
export function providerInfo(): ProviderStatus & { id: string } {
  const s = providerStatus();
  return { ...s, id: s.profile };
}
