-- AlterEnum
ALTER TYPE "ApprovalKind" ADD VALUE 'PROVIDER';

-- AlterTable
ALTER TABLE "Mission" ADD COLUMN     "allowDataUse" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "calls" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "inputTokens" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "maxCalls" INTEGER NOT NULL DEFAULT 60,
ADD COLUMN     "maxCallsPerAgent" INTEGER NOT NULL DEFAULT 25,
ADD COLUMN     "maxInputTokens" INTEGER NOT NULL DEFAULT 400000,
ADD COLUMN     "maxMinutes" INTEGER NOT NULL DEFAULT 45,
ADD COLUMN     "maxOutputTokens" INTEGER NOT NULL DEFAULT 100000,
ADD COLUMN     "modelMs" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "outputTokens" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "resumeAt" TIMESTAMP(3),
ADD COLUMN     "sensitive" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "waitReason" TEXT;

-- AlterTable
ALTER TABLE "Run" ADD COLUMN     "cached" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "contextTrimmed" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "errorKind" TEXT,
ADD COLUMN     "fallbacks" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "quotaWaitMs" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "retries" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "LlmCall" (
    "id" TEXT NOT NULL,
    "callId" TEXT NOT NULL,
    "missionId" TEXT,
    "taskId" TEXT,
    "agentSlug" TEXT,
    "purpose" TEXT NOT NULL,
    "profile" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "errorKind" TEXT,
    "httpStatus" INTEGER,
    "error" TEXT,
    "isFallback" BOOLEAN NOT NULL DEFAULT false,
    "retryIndex" INTEGER NOT NULL DEFAULT 0,
    "repair" BOOLEAN NOT NULL DEFAULT false,
    "cached" BOOLEAN NOT NULL DEFAULT false,
    "latencyMs" INTEGER NOT NULL DEFAULT 0,
    "waitMs" INTEGER NOT NULL DEFAULT 0,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "costUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "contextTrimmed" INTEGER NOT NULL DEFAULT 0,
    "benchmarkId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LlmCall_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AppSetting" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AppSetting_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "ProviderSecret" (
    "provider" TEXT NOT NULL,
    "cipher" TEXT NOT NULL,
    "iv" TEXT NOT NULL,
    "tag" TEXT NOT NULL,
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderSecret_pkey" PRIMARY KEY ("provider")
);

-- CreateTable
CREATE TABLE "ProviderHealth" (
    "provider" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'unknown',
    "lastCheckAt" TIMESTAMP(3),
    "lastOkAt" TIMESTAMP(3),
    "lastError" TEXT,
    "cooldownUntil" TIMESTAMP(3),
    "models" JSONB,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderHealth_pkey" PRIMARY KEY ("provider")
);

-- CreateTable
CREATE TABLE "BenchmarkRun" (
    "id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "profile" TEXT NOT NULL,
    "startedBy" TEXT,
    "providers" JSONB NOT NULL,
    "results" JSONB,
    "report" TEXT,
    "error" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "BenchmarkRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LlmCall_createdAt_idx" ON "LlmCall"("createdAt");

-- CreateIndex
CREATE INDEX "LlmCall_missionId_idx" ON "LlmCall"("missionId");

-- CreateIndex
CREATE INDEX "LlmCall_provider_model_idx" ON "LlmCall"("provider", "model");

-- CreateIndex
CREATE INDEX "LlmCall_agentSlug_idx" ON "LlmCall"("agentSlug");

-- CreateIndex
CREATE INDEX "LlmCall_callId_idx" ON "LlmCall"("callId");

-- AddForeignKey
ALTER TABLE "LlmCall" ADD CONSTRAINT "LlmCall_missionId_fkey" FOREIGN KEY ("missionId") REFERENCES "Mission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

