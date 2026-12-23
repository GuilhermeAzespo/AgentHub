-- Bloco 2: limites conservadores, detecção de falta de progresso e aprovação
-- de limite com valores fechados (nunca infinito).

-- AlterEnum
ALTER TYPE "ApprovalKind" ADD VALUE 'NO_PROGRESS';

-- AlterTable
ALTER TABLE "Mission" ADD COLUMN     "idleWaves" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "lastReviewSig" TEXT,
ALTER COLUMN "maxIterations" SET DEFAULT 12,
ALTER COLUMN "maxCalls" SET DEFAULT 40,
ALTER COLUMN "maxCallsPerAgent" SET DEFAULT 15;

-- AlterTable
ALTER TABLE "Task" ADD COLUMN     "stallCount" INTEGER NOT NULL DEFAULT 0;

