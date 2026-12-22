// Composição do orquestrador para o servidor (Prisma + provedor do ambiente).
// Usar somente em código de servidor (rotas de API e server components).
import { Orchestrator } from "@/orchestrator/engine";
import { PrismaStore } from "@/persistence/prisma-store";
import { prisma } from "@/persistence/db";
import { createProvider, providerIdFromEnv } from "@/providers";
import { PrismaCodeDelivery } from "@/code/delivery";
import { PrismaSecurity } from "@/security/service";

export function getCodeDelivery(): PrismaCodeDelivery {
  return new PrismaCodeDelivery(prisma);
}

export function getSecurityService(): PrismaSecurity {
  return new PrismaSecurity(prisma, getCodeDelivery());
}

export function getOrchestrator(): Orchestrator {
  const code = getCodeDelivery();
  return new Orchestrator(
    new PrismaStore(prisma),
    createProvider(),
    { taskTimeoutMs: Number(process.env.TASK_TIMEOUT_MS) || 60_000 },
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
  const orch = getOrchestrator();
  void orch.runMission(missionId).catch((err) => {
    console.error(`[orquestrador] missão ${missionId} falhou:`, err);
  });
}

export function providerInfo(): { id: string; isMock: boolean; error: string | null } {
  try {
    const p = createProvider();
    return { id: p.id, isMock: p.isMock, error: null };
  } catch (e) {
    return { id: providerIdFromEnv(), isMock: false, error: (e as Error).message };
  }
}
