# syntax=docker/dockerfile:1
# Build context is the repository root:  docker build -f apps/api/Dockerfile .
ARG NODE_IMAGE=node:22-bookworm-slim

# --- bundle: typecheck-free esbuild bundle of server/worker/migrate/prefetch ---
FROM ${NODE_IMAGE} AS build
WORKDIR /repo
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN npm ci -w apps/api -w packages/shared
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/api/src apps/api/src
COPY apps/api/scripts/bundle.mjs apps/api/scripts/bundle.mjs
COPY apps/api/tsconfig.json apps/api/
RUN npm run bundle -w apps/api

# --- deps: production node_modules only (onnxruntime-node, sharp, pdfjs-dist, ... stay external) ---
FROM ${NODE_IMAGE} AS deps
WORKDIR /repo
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN npm ci --omit=dev -w apps/api && mkdir -p apps/api/node_modules

# --- runtime ---
FROM ${NODE_IMAGE}
ENV NODE_ENV=production \
    HF_HOME=/models \
    FILES_DIR=/data/files \
    SECRETS_DIR=/data/secrets \
    PORT=4000
WORKDIR /app/apps/api
COPY --from=deps /repo/node_modules /app/node_modules
COPY --from=deps /repo/apps/api/node_modules ./node_modules
COPY --from=deps /repo/apps/api/package.json ./package.json
COPY --from=build /repo/apps/api/dist ./dist
COPY --chmod=755 apps/api/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
# Writable locations for the non-root user; named volumes mounted here inherit this ownership.
RUN mkdir -p /models /data/files /data/secrets && chown -R node:node /models /data
USER node
# Download the embedding model and run one real embedding at build time: a broken
# onnxruntime-node fails the build, and the first upload does not wait for a download.
RUN node dist/prefetch.js
EXPOSE 4000
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "dist/server.js"]
