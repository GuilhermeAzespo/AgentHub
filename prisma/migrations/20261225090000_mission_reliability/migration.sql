-- Confiabilidade das missões: quem está executando (runner), sinal de vida
-- (heartbeat), etapa atual e último erro; reivindicação idempotente das tarefas.
-- A reclassificação das missões presas é feita no boot (src/lib/recovery.ts),
-- que registra o motivo em eventos sem apagar histórico.

-- AlterTable
ALTER TABLE "Mission" ADD COLUMN     "heartbeatAt" TIMESTAMP(3),
ADD COLUMN     "lastError" TEXT,
ADD COLUMN     "runnerId" TEXT,
ADD COLUMN     "stage" TEXT;

-- AlterTable
ALTER TABLE "Task" ADD COLUMN     "claimedAt" TIMESTAMP(3),
ADD COLUMN     "claimedBy" TEXT,
ADD COLUMN     "heartbeatAt" TIMESTAMP(3);
