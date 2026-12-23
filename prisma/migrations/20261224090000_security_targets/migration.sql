-- Alvos de segurança por DNS/FQDN, IP ou URL, com autorização, escopo, limites,
-- histórico de DNS, auditoria, execução direcionada e relatório PDF.
-- Os alvos já cadastrados são convertidos sem perda (fim deste arquivo).

-- AlterEnum
ALTER TYPE "SecurityScanStatus" ADD VALUE 'STOPPED';

-- CreateEnum
CREATE TYPE "TargetKind" AS ENUM ('FQDN', 'IP', 'URL');

-- CreateEnum
CREATE TYPE "TargetEnvironment" AS ENUM ('PRODUCTION', 'STAGING', 'DEVELOPMENT', 'INTERNAL');

-- AlterTable
ALTER TABLE "Repository" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "SecurityScan" ADD COLUMN     "phase" TEXT,
ADD COLUMN     "phases" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "profile" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "requestedBy" TEXT,
ADD COLUMN     "stopRequested" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "stoppedBy" TEXT,
ADD COLUMN     "targetId" TEXT,
ADD COLUMN     "targetSnapshot" JSONB;

-- AlterTable
ALTER TABLE "SecurityFinding" ADD COLUMN     "phase" TEXT,
ADD COLUMN     "retestCriteria" TEXT,
ADD COLUMN     "targetHost" TEXT,
ADD COLUMN     "targetId" TEXT,
ADD COLUMN     "targetIp" TEXT,
ADD COLUMN     "targetPath" TEXT,
ADD COLUMN     "targetPort" INTEGER;

-- AlterTable
ALTER TABLE "SecuritySchedule" ADD COLUMN     "pausedReason" TEXT,
ADD COLUMN     "targetId" TEXT;

-- AlterTable
ALTER TABLE "SecurityTarget" ADD COLUMN     "allowSubdomains" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "allowedPorts" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
ADD COLUMN     "allowedTests" TEXT[] DEFAULT ARRAY['passive', 'dast_safe']::TEXT[],
ADD COLUMN     "archivedAt" TIMESTAMP(3),
ADD COLUMN     "authorizationExpiresAt" TIMESTAMP(3),
ADD COLUMN     "authorizationNote" TEXT,
ADD COLUMN     "authorizedAt" TIMESTAMP(3),
ADD COLUMN     "authorizedBy" TEXT,
ADD COLUMN     "basePath" TEXT NOT NULL DEFAULT '/',
ADD COLUMN     "credentialRef" TEXT,
ADD COLUMN     "environment" "TargetEnvironment" NOT NULL DEFAULT 'PRODUCTION',
ADD COLUMN     "excludePaths" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "expectedIps" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "host" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "includePaths" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "internalConfirmedAt" TIMESTAMP(3),
ADD COLUMN     "internalConfirmedBy" TEXT,
ADD COLUMN     "isDemo" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "kind" "TargetKind" NOT NULL DEFAULT 'URL',
ADD COLUMN     "lastCheck" JSONB,
ADD COLUMN     "lastCheckedAt" TIMESTAMP(3),
ADD COLUMN     "lastResolvedIps" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "maxConcurrency" INTEGER NOT NULL DEFAULT 2,
ADD COLUMN     "maxDurationMin" INTEGER NOT NULL DEFAULT 15,
ADD COLUMN     "maxRps" DOUBLE PRECISION NOT NULL DEFAULT 2,
ADD COLUMN     "owner" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "port" INTEGER NOT NULL DEFAULT 443,
ADD COLUMN     "protocol" TEXT NOT NULL DEFAULT 'https',
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "value" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "windowEnd" TEXT,
ADD COLUMN     "windowStart" TEXT;

-- CreateTable
CREATE TABLE "Company" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Company_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SecurityTargetResolution" (
    "id" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "ips" TEXT[],
    "changed" BOOLEAN NOT NULL DEFAULT false,
    "note" TEXT NOT NULL DEFAULT '',
    "source" TEXT NOT NULL DEFAULT '',
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SecurityTargetResolution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SecurityTargetAudit" (
    "id" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "by" TEXT NOT NULL,
    "detail" JSONB NOT NULL DEFAULT '{}',
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SecurityTargetAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SecurityReport" (
    "id" TEXT NOT NULL,
    "scanId" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "content" BYTEA NOT NULL,
    "isSimulated" BOOLEAN NOT NULL DEFAULT false,
    "generatedBy" TEXT NOT NULL,
    "generatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SecurityReport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Company_name_key" ON "Company"("name");

-- CreateIndex
CREATE INDEX "SecurityTargetResolution_targetId_at_idx" ON "SecurityTargetResolution"("targetId", "at");

-- CreateIndex
CREATE INDEX "SecurityTargetAudit_targetId_at_idx" ON "SecurityTargetAudit"("targetId", "at");

-- CreateIndex
CREATE INDEX "SecurityReport_scanId_generatedAt_idx" ON "SecurityReport"("scanId", "generatedAt");

-- AddForeignKey
ALTER TABLE "Repository" ADD CONSTRAINT "Repository_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecurityScan" ADD CONSTRAINT "SecurityScan_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "SecurityTarget"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecuritySchedule" ADD CONSTRAINT "SecuritySchedule_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "SecurityTarget"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecurityTargetResolution" ADD CONSTRAINT "SecurityTargetResolution_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "SecurityTarget"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecurityTargetAudit" ADD CONSTRAINT "SecurityTargetAudit_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "SecurityTarget"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecurityReport" ADD CONSTRAINT "SecurityReport_scanId_fkey" FOREIGN KEY ("scanId") REFERENCES "SecurityScan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Migração dos alvos existentes (ex.: https://financas.azespo.com.br/).
-- Cada URL vira um alvo do tipo "URL completa", no mesmo projeto, com host,
-- protocolo, porta e caminho extraídos. A autorização NÃO é inventada: o alvo
-- migrado fica aguardando a confirmação da autorização (com validade) antes do
-- próximo teste dinâmico. Nada é apagado.
-- ---------------------------------------------------------------------------
UPDATE "SecurityTarget"
SET
  "kind" = 'URL',
  "value" = "url",
  "protocol" = COALESCE(lower(substring("url" from '^([A-Za-z]+)://')), 'https'),
  "host" = lower(btrim(regexp_replace(substring("url" from '^[A-Za-z]+://([^/?#]+)'), ':[0-9]+$', ''), '[]')),
  "port" = COALESCE(
    substring(substring("url" from '^[A-Za-z]+://([^/?#]+)') from ':([0-9]+)$')::INTEGER,
    CASE WHEN lower(substring("url" from '^([A-Za-z]+)://')) = 'http' THEN 80 ELSE 443 END
  ),
  "basePath" = COALESCE(NULLIF(substring("url" from '^[A-Za-z]+://[^/?#]+(/[^?#]*)'), ''), '/'),
  "owner" = "createdBy",
  "authorizationNote" = 'Migrado do cadastro anterior de alvos DAST. Confirme a autorização (responsável, data e validade) antes do próximo teste dinâmico.',
  "updatedAt" = CURRENT_TIMESTAMP
WHERE "value" = '';

INSERT INTO "SecurityTargetAudit" ("id", "targetId", "action", "by", "detail", "at")
SELECT 'mig_' || md5(t."id" || 'migrated'), t."id", 'migrated', 'migração 20261224090000',
       jsonb_build_object('url', t."url", 'createdBy', t."createdBy", 'createdAt', t."createdAt", 'note', 'Convertido para o cadastro de alvos sem perda; autorização pendente de confirmação.'),
       CURRENT_TIMESTAMP
FROM "SecurityTarget" t;

-- Testes regulares passam a apontar para o primeiro alvo ativo do projeto.
UPDATE "SecuritySchedule" s
SET "targetId" = (
  SELECT t."id" FROM "SecurityTarget" t
  WHERE t."repositoryId" = s."repositoryId" AND t."enabled" = true
  ORDER BY t."createdAt" ASC
  LIMIT 1
)
WHERE s."targetId" IS NULL;

-- Execuções antigas que testaram um alvo (o escopo citava a URL) ficam ligadas a ele.
UPDATE "SecurityScan" s
SET "targetId" = t."id"
FROM "SecurityTarget" t
WHERE s."targetId" IS NULL
  AND s."repositoryId" = t."repositoryId"
  AND position(t."url" in s."scope") > 0;

-- Achados do DAST antigo: evidência ligada ao alvo (host, porta, caminho, fase).
UPDATE "SecurityFinding" f
SET
  "targetId" = t."id",
  "targetHost" = t."host",
  "targetPort" = t."port",
  "targetPath" = t."basePath",
  "phase" = CASE WHEN f."ruleId" LIKE 'exposed-%' THEN 'surface' ELSE 'tls_headers' END
FROM "SecurityTarget" t
WHERE f."targetId" IS NULL
  AND f."tool" = 'agenthub-dast'
  AND f."repositoryId" = t."repositoryId"
  AND position(substring(t."url" from '^[A-Za-z]+://[^/?#]+') in f."location") > 0;

