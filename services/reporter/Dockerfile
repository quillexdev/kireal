FROM node:24.24.0-bookworm-slim AS engine
ARG ENGINE_URL
ARG ENGINE_SHA256
WORKDIR /engine
COPY services/reporter/fetch-engine.mjs /tmp/
RUN node /tmp/fetch-engine.mjs "$ENGINE_URL" "$ENGINE_SHA256" /engine/kireal_engine
COPY engine/vectors vectors

FROM node:24.24.0-bookworm-slim AS build
WORKDIR /repo
RUN npm install --global pnpm@12.30.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY packages/engine/package.json packages/engine/
COPY packages/chain/package.json packages/chain/
COPY packages/db/package.json packages/db/
COPY services/_shared/package.json services/_shared/
COPY services/reporter/package.json services/reporter/
RUN pnpm install --frozen-lockfile --filter kireal --filter "@kireal/reporter..."
COPY tsconfig.base.json ./
COPY scripts/bundle.mjs scripts/
COPY engine/release.json engine/
COPY packages packages
COPY services/_shared services/_shared
COPY services/reporter services/reporter
RUN cd services/reporter && pnpm run build

FROM node:24.24.0-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=engine /engine ./engine
COPY --from=build /repo/services/reporter/dist ./dist
USER node
CMD ["node", "--enable-source-maps", "dist/main.js"]
