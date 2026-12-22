#!/bin/sh
# Entrypoint do container: aplica migrations, roda o seed (opcional) e sobe o Next.js.
set -e

# Valida o formato da DATABASE_URL e explica o erro no log (sem expor a senha).
node ./scripts/check-database-url.mjs

echo "[entrypoint] Aplicando migrations (prisma migrate deploy)..."
node /opt/prisma-cli/node_modules/prisma/build/index.js migrate deploy --schema=./prisma/schema.prisma

if [ "$RUN_SEED" = "true" ]; then
  echo "[entrypoint] RUN_SEED=true: criando/atualizando dados iniciais (idempotente)..."
  node ./prisma/seed.mjs
fi

echo "[entrypoint] Iniciando AgentHub em ${HOSTNAME:-0.0.0.0}:${PORT:-3000}"
exec node server.js
