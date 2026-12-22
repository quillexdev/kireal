FROM node:24.24.0-bookworm-slim AS build
WORKDIR /repo
RUN npm install --global pnpm@12.30.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY packages/engine/package.json packages/engine/
COPY packages/chain/package.json packages/chain/
COPY packages/db/package.json packages/db/
COPY services/_shared/package.json services/_shared/
COPY services/api/package.json services/api/
RUN pnpm install --frozen-lockfile --filter kireal --filter "@kireal/api..."
COPY tsconfig.base.json ./
COPY scripts/bundle.mjs scripts/
COPY engine/verdict.json engine/
COPY packages packages
COPY services/_shared services/_shared
COPY services/api services/api
RUN cd services/api && node ../../scripts/bundle.mjs src/main.ts dist/main.js && node ../../scripts/bundle.mjs src/migrate.ts dist/migrate.js

FROM node:24.24.0-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /repo/services/api/dist ./dist
USER node
CMD ["node", "--enable-source-maps", "dist/main.js"]
