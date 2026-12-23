-- AlterEnum
ALTER TYPE "FindingStatus" ADD VALUE 'DUPLICATE';

-- AlterTable
ALTER TABLE "SecurityFinding" ADD COLUMN     "duplicateOfId" TEXT,
ADD COLUMN     "lastSeenAt" TIMESTAMP(3),
ADD COLUMN     "seenCount" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "suppressionId" TEXT;

-- AlterTable
ALTER TABLE "SecurityAlert" ADD COLUMN     "lastSeenAt" TIMESTAMP(3),
ADD COLUMN     "seenCount" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "SecuritySuppression" (
    "id" TEXT NOT NULL,
    "repositoryId" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "decidedBy" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "validUntil" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "revokedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SecuritySuppression_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SecuritySuppression_repositoryId_fingerprint_key" ON "SecuritySuppression"("repositoryId", "fingerprint");

-- AddForeignKey
ALTER TABLE "SecurityFinding" ADD CONSTRAINT "SecurityFinding_suppressionId_fkey" FOREIGN KEY ("suppressionId") REFERENCES "SecuritySuppression"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecuritySuppression" ADD CONSTRAINT "SecuritySuppression_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "Repository"("id") ON DELETE CASCADE ON UPDATE CASCADE;

