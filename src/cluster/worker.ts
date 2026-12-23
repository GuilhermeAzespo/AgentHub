// Laço do worker de missões (1 por processo). SOMENTE NO SERVIDOR.
// Sinal de vida em WorkerNode + pega da fila o que couber neste host.
// MISSION_WORKER_ENABLED=false: o host só registra o sinal (aparece como "só interface").
import { prisma } from "@/persistence/db";
import { stallMs } from "@/domain/lifecycle";
import { purgeLeases } from "./lease";
import { purgeWorkers, workerConfig, workerTick } from "./queue";

const g = globalThis as unknown as { __agenthubMissionWorker?: NodeJS.Timeout };

export function startMissionWorker() {
  if (g.__agenthubMissionWorker) return;
  const cfg = workerConfig();
  let busy = false;
  let lastPurge = 0;
  let lastSkipLog = 0;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const [{ isMissionRunning }, { localLoad, startHere }] = await Promise.all([import("@/orchestrator/engine"), import("@/lib/runtime")]);
      const r = await workerTick(prisma, {
        cfg,
        staleMs: stallMs(),
        running: localLoad,
        isRunningHere: isMissionRunning,
        start: startHere,
      });
      if (r.started.length) console.log(`[fila] ${r.started.length} missão(ões) pegas da fila neste host.`);
      if (r.skippedNoFiles && Date.now() - lastSkipLog > 10 * 60_000) {
        lastSkipLog = Date.now();
        console.log(`[fila] ${r.skippedNoFiles} missão(ões) na fila com workspace que este host não enxerga (monte o mesmo volume em WORKSPACE_ROOT em todos os hosts).`);
      }
      if (Date.now() - lastPurge > 10 * 60_000) {
        lastPurge = Date.now();
        await Promise.all([purgeWorkers(prisma), purgeLeases(prisma)]).catch(() => undefined);
      }
    } catch (e) {
      console.error("[fila] worker:", (e as Error).message);
    } finally {
      busy = false;
    }
  };
  g.__agenthubMissionWorker = setInterval(() => void tick(), cfg.pollMs);
  g.__agenthubMissionWorker.unref?.();
  setTimeout(() => void tick(), 2_000).unref?.();
  console.log(
    cfg.enabled
      ? `[fila] worker de missões ligado: até ${cfg.concurrency} ao mesmo tempo, olhando a fila a cada ${Math.round(cfg.pollMs / 1000)} s.`
      : "[fila] worker de missões desligado neste host (MISSION_WORKER_ENABLED=false): só interface/API.",
  );
}
