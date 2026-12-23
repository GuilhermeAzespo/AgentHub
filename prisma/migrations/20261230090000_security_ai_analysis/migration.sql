-- Resultado honesto sem IA: estado da análise do Rex/Bia por execução, fila de
-- reanálise e versão de cada PDF (as antigas ficam no histórico).

-- AlterTable
ALTER TABLE "SecurityScan" ADD COLUMN     "aiAnalysis" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "aiNextRetryAt" TIMESTAMP(3),
ADD COLUMN     "aiStatus" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "SecurityReport" ADD COLUMN     "aiStatus" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- Versões dos PDFs já existentes, na ordem em que foram gerados.
UPDATE "SecurityReport" r
SET "version" = v.n
FROM (SELECT "id", ROW_NUMBER() OVER (PARTITION BY "scanId" ORDER BY "generatedAt", "id") AS n FROM "SecurityReport") v
WHERE r."id" = v."id";

-- CreateIndex
CREATE INDEX "SecurityScan_aiStatus_aiNextRetryAt_idx" ON "SecurityScan"("aiStatus", "aiNextRetryAt");
