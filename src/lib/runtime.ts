// Composição do orquestrador para o servidor (Prisma + provedores de IA).
// Usar somente em código de servidor (rotas de API e server components).
import { Orchestrator } from "@/orchestrator/engine";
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

/**
 * Dispara a missão em segundo plano, no próprio processo Node (a resposta HTTP
 * volta na hora e a tela acompanha por polling). Limitação conhecida do MVP:
 * se o container reiniciar no meio, a missão fica parada até alguém clicar em
 * "Retomar" — uma fila de jobs persistente está no roadmap.
 */
export function runInBackground(missionId: string): void {
  void ensureLlmSettings()
    .then(() => getOrchestrator().runMission(missionId))
    .catch((err) => {
      console.error(`[orquestrador] missão ${missionId} falhou:`, err);
    });
}

/** Perfil atual para a interface (selo, avisos). */
export function providerInfo(): ProviderStatus & { id: string } {
  const s = providerStatus();
  return { ...s, id: s.profile };
}
