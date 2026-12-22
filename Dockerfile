# syntax=docker/dockerfile:1
# =============================================================
# AgentHub — imagem de produção (Easypanel)
# Etapas: deps → builder → prisma-cli → runner (standalone, não-root)
# =============================================================
ARG NODE_IMAGE=node:22-alpine

FROM ${NODE_IMAGE} AS base
# openssl: exigido pelos engines do Prisma; libc6-compat: binários nativos no alpine
RUN apk add --no-cache openssl libc6-compat
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

# ---------- 1) dependências ----------
FROM base AS deps
COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci --no-audit --no-fund

# ---------- 2) build ----------
FROM base AS builder
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npx prisma generate && npm run build

# ---------- 3) Prisma CLI isolado (só para "migrate deploy" no start) ----------
# Mesma versão do package-lock, instalada à parte para não levar todas as devDependencies.
FROM base AS prisma-cli
WORKDIR /opt/prisma-cli
COPY package-lock.json /tmp/package-lock.json
RUN echo '{"private":true}' > package.json \
 && PRISMA_VERSION=$(node -p "require('/tmp/package-lock.json').packages['node_modules/prisma'].version") \
 && npm install --omit=dev --no-audit --no-fund "prisma@${PRISMA_VERSION}"

# ---------- 4) execução ----------
FROM base AS runner
ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0

RUN addgroup -S -g 1001 nodejs && adduser -S -u 1001 -G nodejs nextjs

# Workspaces das missões de código (monte um VOLUME persistente aqui no Easypanel).
ENV WORKSPACE_ROOT=/data/workspaces
RUN mkdir -p /data/workspaces && chown -R nextjs:nodejs /data

# Servidor standalone do Next.js + arquivos estáticos
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/public ./public
# Schema, migrations e seed
COPY --from=builder --chown=nextjs:nodejs /app/prisma ./prisma
COPY --from=builder --chown=nextjs:nodejs /app/scripts ./scripts
# Prisma Client gerado (inclui o query engine para linux-musl)
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/@prisma/client ./node_modules/@prisma/client
# Prisma CLI para as migrations
COPY --from=prisma-cli /opt/prisma-cli /opt/prisma-cli

COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod 755 /usr/local/bin/docker-entrypoint.sh

USER nextjs
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/api/health" > /dev/null || exit 1

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
