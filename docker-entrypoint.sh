#!/bin/sh
# Entrypoint do container: aplica migrations, roda o seed (opcional) e sobe o Next.js.
set -e

if [ -z "$DATABASE_URL" ]; then
  echo "[entrypoint] ERRO: DATABASE_URL não está definida." >&2
  exit 1
fi

echo "[entrypoint] Aplicando migrations (prisma migrate deploy)..."
node /opt/prisma-cli/node_modules/prisma/build/index.js migrate deploy --schema=./prisma/schema.prisma

if [ "$RUN_SEED" = "true" ]; then
  echo "[entrypoint] RUN_SEED=true: criando/atualizando dados iniciais (idempotente)..."
  node ./prisma/seed.mjs
fi

echo "[entrypoint] Iniciando AgentHub em ${HOSTNAME:-0.0.0.0}:${PORT:-3000}"
exec node server.js
