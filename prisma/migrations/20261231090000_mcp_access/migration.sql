-- AlterEnum
ALTER TYPE "ApprovalKind" ADD VALUE 'MCP_REQUEST';

-- CreateTable
CREATE TABLE "McpKey" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "scopes" TEXT[],
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    "lastUsedIp" TEXT,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "revokedBy" TEXT,
    "rotatedFromId" TEXT,

    CONSTRAINT "McpKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "McpAudit" (
    "id" TEXT NOT NULL,
    "keyId" TEXT,
    "keyPrefix" TEXT,
    "method" TEXT NOT NULL,
    "target" TEXT,
    "params" JSONB,
    "result" TEXT NOT NULL,
    "error" TEXT,
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "ip" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "McpAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "McpIdempotency" (
    "id" TEXT NOT NULL,
    "keyId" TEXT NOT NULL,
    "idemKey" TEXT NOT NULL,
    "tool" TEXT NOT NULL,
    "missionId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "McpIdempotency_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "McpKey_hash_key" ON "McpKey"("hash");

-- CreateIndex
CREATE INDEX "McpKey_revokedAt_idx" ON "McpKey"("revokedAt");

-- CreateIndex
CREATE INDEX "McpAudit_createdAt_idx" ON "McpAudit"("createdAt");

-- CreateIndex
CREATE INDEX "McpAudit_keyId_createdAt_idx" ON "McpAudit"("keyId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "McpIdempotency_keyId_idemKey_key" ON "McpIdempotency"("keyId", "idemKey");

-- AddForeignKey
ALTER TABLE "McpAudit" ADD CONSTRAINT "McpAudit_keyId_fkey" FOREIGN KEY ("keyId") REFERENCES "McpKey"("id") ON DELETE SET NULL ON UPDATE CASCADE;

