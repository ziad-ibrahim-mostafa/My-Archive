# ============================================================================
# Stage 1: Dependencies
# ============================================================================
FROM node:24-bookworm-slim AS deps
WORKDIR /app

# Install minimal build fallback tools in case prebuild-install ever needs them
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json* ./
RUN npm install

# ============================================================================
# Stage 2: Builder
# ============================================================================
FROM node:24-bookworm-slim AS builder
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY . .

ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_ENV=production

RUN npm run build

# ============================================================================
# Stage 3: Production Runner
# ============================================================================
FROM node:24-bookworm-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
ENV DATABASE_PATH=/data/db/archive.db
ENV MEDIA_DIR=/data/media
ENV TMP_DIR=/data/tmp

# Create persistent volume mount points owned by non-root user (node:node)
RUN mkdir -p /data/db /data/media /data/tmp \
  && chown -R node:node /data /app

# Copy Next.js standalone output and required runtime assets
COPY --chown=node:node --from=builder /app/.next/standalone ./
COPY --chown=node:node --from=builder /app/.next/static ./.next/static
COPY --chown=node:node --from=builder /app/src/lib/db/migrations ./src/lib/db/migrations
COPY --chown=node:node --from=builder /app/messages ./messages

USER node
EXPOSE 3000

CMD ["node", "server.js"]
