-- CreateEnum
CREATE TYPE "SecurityScanKind" AS ENUM ('GATE', 'MANUAL', 'DAILY', 'WEEKLY', 'MONTHLY', 'RELEASE');

-- CreateEnum
CREATE TYPE "SecurityScanStatus" AS ENUM ('RUNNING', 'PASSED', 'BLOCKED', 'ERROR');

-- CreateEnum
CREATE TYPE "Severity" AS ENUM ('CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO');

-- CreateEnum
CREATE TYPE "FindingStatus" AS ENUM ('OPEN', 'IN_FIX', 'AWAITING_RETEST', 'FIXED', 'FALSE_POSITIVE', 'RISK_ACCEPTED');

-- CreateEnum
CREATE TYPE "ScheduleFrequency" AS ENUM ('DAILY', 'WEEKLY', 'MONTHLY');

-- AlterEnum
ALTER TYPE "ApprovalKind" ADD VALUE 'SECURITY_FIX';

-- AlterTable
ALTER TABLE "MissionWorkspace" ADD COLUMN     "securityRounds" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "SecurityScan" (
    "id" TEXT NOT NULL,
    "kind" "SecurityScanKind" NOT NULL,
    "trigger" TEXT NOT NULL,
    "status" "SecurityScanStatus" NOT NULL DEFAULT 'RUNNING',
    "round" INTEGER NOT NULL DEFAULT 1,
    "repositoryId" TEXT,
    "workspaceId" TEXT,
    "missionId" TEXT,
    "scheduleId" TEXT,
    "scope" TEXT NOT NULL DEFAULT '',
    "tools" JSONB NOT NULL DEFAULT '[]',
    "counts" JSONB NOT NULL DEFAULT '{}',
    "summary" TEXT NOT NULL DEFAULT '',
    "verdict" TEXT,
    "log" TEXT NOT NULL DEFAULT '',
    "sbom" JSONB,
    "costUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "isSimulated" BOOLEAN NOT NULL DEFAULT false,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "durationMs" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "SecurityScan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SecurityFinding" (
    "id" TEXT NOT NULL,
    "repositoryId" TEXT,
    "workspaceId" TEXT,
    "missionId" TEXT,
    "scanId" TEXT NOT NULL,
    "lastSeenScanId" TEXT,
    "fingerprint" TEXT NOT NULL,
    "tool" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "cwe" TEXT,
    "cvss" DOUBLE PRECISION,
    "severity" "Severity" NOT NULL,
    "location" TEXT NOT NULL DEFAULT '',
    "evidence" TEXT NOT NULL DEFAULT '',
    "impact" TEXT NOT NULL DEFAULT '',
    "recommendation" TEXT NOT NULL DEFAULT '',
    "status" "FindingStatus" NOT NULL DEFAULT 'OPEN',
    "triaged" BOOLEAN NOT NULL DEFAULT false,
    "triageNote" TEXT,
    "assigneeAgentId" TEXT,
    "dueAt" TIMESTAMP(3),
    "fixTaskId" TEXT,
    "retestCount" INTEGER NOT NULL DEFAULT 0,
    "riskAcceptedBy" TEXT,
    "riskAcceptedAt" TIMESTAMP(3),
    "riskAcceptedUntil" TIMESTAMP(3),
    "riskJustification" TEXT,
    "history" JSONB NOT NULL DEFAULT '[]',
    "isSimulated" BOOLEAN NOT NULL DEFAULT false,
    "fixedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SecurityFinding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SecuritySchedule" (
    "id" TEXT NOT NULL,
    "repositoryId" TEXT NOT NULL,
    "frequency" "ScheduleFrequency" NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "hour" INTEGER NOT NULL DEFAULT 3,
    "minute" INTEGER NOT NULL DEFAULT 0,
    "weekday" INTEGER,
    "monthDay" INTEGER,
    "nextRunAt" TIMESTAMP(3) NOT NULL,
    "lastRunAt" TIMESTAMP(3),
    "lastScanId" TEXT,
    "lastStatus" "SecurityScanStatus",
    "lockedUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SecuritySchedule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SecurityTarget" (
    "id" TEXT NOT NULL,
    "repositoryId" TEXT,
    "url" TEXT NOT NULL,
    "label" TEXT NOT NULL DEFAULT '',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SecurityTarget_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SecurityAlert" (
    "id" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "severity" "Severity",
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "repositoryId" TEXT,
    "findingId" TEXT,
    "scanId" TEXT,
    "missionId" TEXT,
    "acknowledgedAt" TIMESTAMP(3),
    "acknowledgedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SecurityAlert_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SecurityScan_repositoryId_startedAt_idx" ON "SecurityScan"("repositoryId", "startedAt");

-- CreateIndex
CREATE INDEX "SecurityScan_workspaceId_startedAt_idx" ON "SecurityScan"("workspaceId", "startedAt");

-- CreateIndex
CREATE INDEX "SecurityFinding_repositoryId_status_idx" ON "SecurityFinding"("repositoryId", "status");

-- CreateIndex
CREATE INDEX "SecurityFinding_workspaceId_status_idx" ON "SecurityFinding"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "SecurityFinding_fingerprint_idx" ON "SecurityFinding"("fingerprint");

-- CreateIndex
CREATE INDEX "SecuritySchedule_enabled_nextRunAt_idx" ON "SecuritySchedule"("enabled", "nextRunAt");

-- CreateIndex
CREATE UNIQUE INDEX "SecuritySchedule_repositoryId_frequency_key" ON "SecuritySchedule"("repositoryId", "frequency");

-- CreateIndex
CREATE UNIQUE INDEX "SecurityTarget_repositoryId_url_key" ON "SecurityTarget"("repositoryId", "url");

-- CreateIndex
CREATE UNIQUE INDEX "SecurityAlert_dedupeKey_key" ON "SecurityAlert"("dedupeKey");

-- CreateIndex
CREATE INDEX "SecurityAlert_acknowledgedAt_idx" ON "SecurityAlert"("acknowledgedAt");

-- AddForeignKey
ALTER TABLE "SecurityScan" ADD CONSTRAINT "SecurityScan_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "Repository"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecurityScan" ADD CONSTRAINT "SecurityScan_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "MissionWorkspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecurityScan" ADD CONSTRAINT "SecurityScan_missionId_fkey" FOREIGN KEY ("missionId") REFERENCES "Mission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecurityFinding" ADD CONSTRAINT "SecurityFinding_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "Repository"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecurityFinding" ADD CONSTRAINT "SecurityFinding_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "MissionWorkspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecurityFinding" ADD CONSTRAINT "SecurityFinding_missionId_fkey" FOREIGN KEY ("missionId") REFERENCES "Mission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecurityFinding" ADD CONSTRAINT "SecurityFinding_scanId_fkey" FOREIGN KEY ("scanId") REFERENCES "SecurityScan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecurityFinding" ADD CONSTRAINT "SecurityFinding_assigneeAgentId_fkey" FOREIGN KEY ("assigneeAgentId") REFERENCES "Agent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecuritySchedule" ADD CONSTRAINT "SecuritySchedule_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "Repository"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecurityTarget" ADD CONSTRAINT "SecurityTarget_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "Repository"("id") ON DELETE CASCADE ON UPDATE CASCADE;

