-- CreateEnum
CREATE TYPE "RepositoryKind" AS ENUM ('GITHUB', 'NEW_PROJECT');

-- CreateEnum
CREATE TYPE "DeliveryStatus" AS ENUM ('IN_PROGRESS', 'IN_REVIEW', 'AWAITING_APPROVAL', 'MERGED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ChangeType" AS ENUM ('ADDED', 'MODIFIED', 'DELETED');

-- CreateEnum
CREATE TYPE "TestRunStatus" AS ENUM ('PASSED', 'FAILED', 'TIMEOUT', 'SKIPPED');

-- CreateEnum
CREATE TYPE "PullRequestStatus" AS ENUM ('DRAFT', 'OPEN', 'MERGED', 'CLOSED', 'UNAVAILABLE');

-- CreateEnum
CREATE TYPE "ReviewVerdict" AS ENUM ('APPROVED', 'CHANGES_REQUESTED');

-- AlterEnum
ALTER TYPE "ApprovalKind" ADD VALUE 'MERGE';

-- CreateTable
CREATE TABLE "Repository" (
    "id" TEXT NOT NULL,
    "kind" "RepositoryKind" NOT NULL,
    "name" TEXT NOT NULL,
    "owner" TEXT,
    "repo" TEXT,
    "defaultBranch" TEXT NOT NULL DEFAULT 'main',
    "description" TEXT NOT NULL DEFAULT '',
    "commands" TEXT[],
    "isDemo" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Repository_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MissionWorkspace" (
    "id" TEXT NOT NULL,
    "missionId" TEXT NOT NULL,
    "repositoryId" TEXT NOT NULL,
    "baseBranch" TEXT NOT NULL,
    "branch" TEXT NOT NULL,
    "baseSha" TEXT,
    "headSha" TEXT,
    "status" "DeliveryStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "previewEntry" TEXT,
    "previewKey" TEXT NOT NULL,
    "remoteError" TEXT,
    "reviewRounds" INTEGER NOT NULL DEFAULT 0,
    "isSimulated" BOOLEAN NOT NULL DEFAULT false,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MissionWorkspace_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CodeChange" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "type" "ChangeType" NOT NULL,
    "additions" INTEGER NOT NULL DEFAULT 0,
    "deletions" INTEGER NOT NULL DEFAULT 0,
    "diff" TEXT NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'text',
    "authorAgentId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CodeChange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Commit" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "sha" TEXT NOT NULL,
    "remoteSha" TEXT,
    "message" TEXT NOT NULL,
    "authorAgentId" TEXT,
    "taskId" TEXT,
    "files" TEXT[],
    "additions" INTEGER NOT NULL DEFAULT 0,
    "deletions" INTEGER NOT NULL DEFAULT 0,
    "patch" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Commit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PullRequest" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "status" "PullRequestStatus" NOT NULL DEFAULT 'DRAFT',
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "number" INTEGER,
    "url" TEXT,
    "checksStatus" TEXT,
    "checksSummary" TEXT,
    "checkedAt" TIMESTAMP(3),
    "unavailableReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PullRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TestRun" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "round" INTEGER NOT NULL DEFAULT 1,
    "kind" TEXT NOT NULL,
    "command" TEXT NOT NULL,
    "status" "TestRunStatus" NOT NULL,
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "summary" TEXT NOT NULL,
    "log" TEXT NOT NULL,
    "isSimulated" BOOLEAN NOT NULL DEFAULT false,
    "agentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TestRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Artifact" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Artifact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CodeReview" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "round" INTEGER NOT NULL,
    "reviewerId" TEXT,
    "verdict" "ReviewVerdict" NOT NULL,
    "summary" TEXT NOT NULL,
    "approvedPoints" TEXT[],
    "risks" TEXT[],
    "requestedChanges" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CodeReview_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Repository_owner_repo_key" ON "Repository"("owner", "repo");

-- CreateIndex
CREATE UNIQUE INDEX "MissionWorkspace_missionId_key" ON "MissionWorkspace"("missionId");

-- CreateIndex
CREATE UNIQUE INDEX "MissionWorkspace_previewKey_key" ON "MissionWorkspace"("previewKey");

-- CreateIndex
CREATE INDEX "MissionWorkspace_status_idx" ON "MissionWorkspace"("status");

-- CreateIndex
CREATE UNIQUE INDEX "CodeChange_workspaceId_path_key" ON "CodeChange"("workspaceId", "path");

-- CreateIndex
CREATE INDEX "Commit_workspaceId_createdAt_idx" ON "Commit"("workspaceId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PullRequest_workspaceId_key" ON "PullRequest"("workspaceId");

-- CreateIndex
CREATE INDEX "TestRun_workspaceId_createdAt_idx" ON "TestRun"("workspaceId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Artifact_workspaceId_kind_key" ON "Artifact"("workspaceId", "kind");

-- CreateIndex
CREATE INDEX "CodeReview_workspaceId_createdAt_idx" ON "CodeReview"("workspaceId", "createdAt");

-- AddForeignKey
ALTER TABLE "MissionWorkspace" ADD CONSTRAINT "MissionWorkspace_missionId_fkey" FOREIGN KEY ("missionId") REFERENCES "Mission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MissionWorkspace" ADD CONSTRAINT "MissionWorkspace_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "Repository"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodeChange" ADD CONSTRAINT "CodeChange_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "MissionWorkspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodeChange" ADD CONSTRAINT "CodeChange_authorAgentId_fkey" FOREIGN KEY ("authorAgentId") REFERENCES "Agent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Commit" ADD CONSTRAINT "Commit_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "MissionWorkspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Commit" ADD CONSTRAINT "Commit_authorAgentId_fkey" FOREIGN KEY ("authorAgentId") REFERENCES "Agent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PullRequest" ADD CONSTRAINT "PullRequest_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "MissionWorkspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TestRun" ADD CONSTRAINT "TestRun_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "MissionWorkspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TestRun" ADD CONSTRAINT "TestRun_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Artifact" ADD CONSTRAINT "Artifact_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "MissionWorkspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodeReview" ADD CONSTRAINT "CodeReview_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "MissionWorkspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodeReview" ADD CONSTRAINT "CodeReview_reviewerId_fkey" FOREIGN KEY ("reviewerId") REFERENCES "Agent"("id") ON DELETE SET NULL ON UPDATE CASCADE;
