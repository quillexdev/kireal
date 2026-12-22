# The only service with keys. They arrive as variables when it runs, and never while it is built.
FROM node:24.24.0-bookworm-slim AS foundry
ARG FOUNDRY_VERSION=v1.11.0
ARG FOUNDRY_SHA256=efd0d8fedb6d8d07c33a66ce3743fe146b63d5f7f673f3e5b77538a0e9088b99
ARG SOLC_SHA256=f3e987dc6ecebd4bd350c48edcbc320b46cf9e3109bd3fc3d88f1acaf4c428f7
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
 && curl -fsSL -o /tmp/foundry.tar.gz "https://github.com/foundry-rs/foundry/releases/download/${FOUNDRY_VERSION}/foundry_${FOUNDRY_VERSION}_linux_amd64.tar.gz" \
 && echo "${FOUNDRY_SHA256}  /tmp/foundry.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/foundry.tar.gz -C /usr/local/bin forge \
 && mkdir -p /svm/0.8.30 \
 && curl -fsSL -o /svm/0.8.30/solc-0.8.30 "https://binaries.soliditylang.org/linux-amd64/solc-linux-amd64-v0.8.30+commit.73712a01" \
 && echo "${SOLC_SHA256}  /svm/0.8.30/solc-0.8.30" | sha256sum -c - \
 && chmod 755 /svm/0.8.30/solc-0.8.30

FROM node:24.24.0-bookworm-slim AS build
WORKDIR /repo
RUN npm install --global pnpm@12.30.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY packages/engine/package.json packages/engine/
COPY packages/chain/package.json packages/chain/
COPY packages/db/package.json packages/db/
COPY services/_shared/package.json services/_shared/
COPY services/api/package.json services/api/
COPY services/indexer/package.json services/indexer/
COPY services/reporter/package.json services/reporter/
COPY services/ops/package.json services/ops/
COPY contracts/package.json contracts/
RUN pnpm install --frozen-lockfile --filter kireal --filter "@kireal/ops..." --filter @kireal/contracts
COPY tsconfig.base.json ./
COPY scripts/bundle.mjs scripts/
COPY engine/release.json engine/verdict.json engine/
COPY engine/vectors engine/vectors
COPY packages packages
COPY services/_shared services/_shared
COPY services/api services/api
COPY services/indexer services/indexer
COPY services/reporter services/reporter
COPY services/ops services/ops
RUN cd services/ops && node ../../scripts/bundle.mjs src/main.ts dist/main.js
# What is compiled here is what every network gets. The same sources were tested on the workbench.
COPY --from=foundry /usr/local/bin/forge /usr/local/bin/forge
COPY --from=foundry /svm /root/.svm
COPY contracts contracts
RUN node contracts/script/collect-artifacts.mjs && cd contracts && forge build --offline

FROM node:24.24.0-bookworm-slim
ENV NODE_ENV=production
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=foundry /usr/local/bin/forge /usr/local/bin/forge
COPY --from=foundry --chown=node:node /svm /home/node/.svm
COPY --from=build --chown=node:node /repo/contracts ./contracts
COPY --from=build /repo/services/ops/dist ./dist
COPY services/ops/run.sh ./
CMD ["sh", "/app/run.sh"]
