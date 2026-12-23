-- Diagnóstico dos provedores: causa classificada do erro, quando aconteceu,
-- modelo tentado, previsão de retorno (informada pelo provedor ou estimada)
-- e estado do circuit breaker sobrevivendo a reinício.

-- AlterTable
ALTER TABLE "LlmCall" ADD COLUMN     "errorCause" TEXT;

-- AlterTable
ALTER TABLE "ProviderHealth" ADD COLUMN     "breakerKind" TEXT,
ADD COLUMN     "breakerReason" TEXT,
ADD COLUMN     "lastErrorAt" TIMESTAMP(3),
ADD COLUMN     "lastErrorCause" TEXT,
ADD COLUMN     "lastHttpStatus" INTEGER,
ADD COLUMN     "lastModel" TEXT,
ADD COLUMN     "retryAt" TIMESTAMP(3),
ADD COLUMN     "retrySource" TEXT;
