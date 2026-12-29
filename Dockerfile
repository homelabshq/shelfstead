# Node only ever runs on the build machine's own architecture here, so building
# the ARM image on an x86 runner doesn't have to emulate it.
FROM --platform=$BUILDPLATFORM node:24-slim AS base
RUN corepack enable pnpm
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

FROM base AS build
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY tsconfig.json ./
COPY src/ ./src/
RUN pnpm build

# Production dependencies, with the better-sqlite3 binary for the target platform
FROM base AS deps
ARG TARGETARCH
RUN npm_config_arch="$(echo "$TARGETARCH" | sed 's/amd64/x64/')" \
    pnpm install --prod --frozen-lockfile

FROM node:24-slim
# aria2 downloads the files, wget is only used by the health check
RUN apt-get update \
    && apt-get install -y --no-install-recommends aria2 wget ca-certificates \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
WORKDIR /app

COPY package.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY drizzle/ ./drizzle/
COPY public/ ./public/
COPY LICENSE-MIT LICENSE-APACHE THIRD-PARTY-LICENSES ./

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
    CMD wget -qO /dev/null "http://127.0.0.1:${PORT:-3000}/health" || exit 1

CMD ["node", "dist/index.js"]
