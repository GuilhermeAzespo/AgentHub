-- AlterTable
ALTER TABLE "SecurityTarget" ADD COLUMN     "lastResolvedAt" TIMESTAMP(3),
ADD COLUMN     "lastResolvedSource" TEXT;

