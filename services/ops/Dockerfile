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

# Backups need programs of the server's major version, and Debian only has older ones.
FROM node:24.24.0-bookworm-slim AS postgres
ARG PGDG_KEY_SHA256=0144068502a1eddd2a0280ede10ef607d1ec592ce819940991203941564e8e76
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
 && curl -fsSL -o /usr/share/keyrings/pgdg.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc \
 && echo "${PGDG_KEY_SHA256}  /usr/share/keyrings/pgdg.asc" | sha256sum -c - \
 && echo "deb [signed-by=/usr/share/keyrings/pgdg.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" \
    > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update && apt-get install -y --no-install-recommends postgresql-client-18 \
 && mkdir -p /client/bin /client/lib \
 && cp /usr/lib/postgresql/18/bin/pg_dump /usr/lib/postgresql/18/bin/pg_restore /client/bin \
 && cp -L /usr/lib/x86_64-linux-gnu/libpq.so.5 /client/lib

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
COPY deployments deployments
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
# The suites "web" and "content" look at the website with Chromium. This is the build without a window that belongs to
# Playwright's version in the lockfile, so both change together. It speaks English, and records no videos.
ARG CHROMIUM_SHA256=f97d08df3502f909fdcaec1d608ae12b3e0e9b461aa9414e6335a43aa1c764ad
RUN PLAYWRIGHT_BROWSERS_PATH=/browsers node node_modules/playwright-core/cli.js install --only-shell chromium \
 && rm -rf /browsers/ffmpeg-* \
 && cd /browsers/chromium_headless_shell-*/chrome-headless-shell-linux64 \
 && echo "${CHROMIUM_SHA256}  chrome-headless-shell" | sha256sum -c - \
 && find locales -type f ! -name "en-US*" -delete
# The bundle leaves out the packages that drive it. These are they, with everything that they need, but without types.
RUN node -e ' \
  const { cpSync, globSync, readFileSync } = require("node:fs"); \
  const names = new Set(["@playwright/test", "@axe-core/playwright", "lighthouse"]); \
  const filter = (path) => !/\.(ts|cts|mts|map|md)$/.test(path); \
  for (const name of names) { \
    cpSync(`node_modules/${name}`, `/browser-packages/${name}`, { recursive: true, filter }); \
    for (const file of globSync(`node_modules/${name}/{,node_modules/{,@*/}*/}package.json`)) { \
      const { dependencies = {} } = JSON.parse(readFileSync(file, "utf8")); \
      for (const next of Object.keys(dependencies)) names.add(next); \
    } \
  }'

FROM node:24.24.0-bookworm-slim
ENV NODE_ENV=production PLAYWRIGHT_BROWSERS_PATH=/app/browsers
# What comes after the certificates is for Chromium: a font for signs that the website's own fonts don't have, and the
# libraries that it's linked to.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates fontconfig-config fonts-dejavu-core \
    libasound2 libatk-bridge2.0-0 libatk1.0-0 libatspi2.0-0 libdbus-1-3 libexpat1 libgbm1 libglib2.0-0 libnspr4 libnss3 \
    libudev1 libx11-6 libxcb1 libxcomposite1 libxdamage1 libxext6 libxfixes3 libxkbcommon0 libxrandr2 \
 && rm -rf /var/lib/apt/lists/*
# Only the two programs and their library. The whole package would bring Perl along.
COPY --from=postgres /client /usr/local
RUN apt-get update && apt-get install -y --no-install-recommends libgssapi-krb5-2 libldap-2.5-0 \
 && rm -rf /var/lib/apt/lists/* && ldconfig && pg_dump --version && pg_restore --version
WORKDIR /app
COPY --from=build /browsers ./browsers
COPY --from=build /browser-packages ./node_modules
# Better here than in the middle of a suite.
RUN ! ldd browsers/*/*/chrome-headless-shell | grep "not found" \
 && node -e 'Promise.all(["@playwright/test", "@axe-core/playwright", "lighthouse"].map((name) => import(name)))'
COPY --from=foundry /usr/local/bin/forge /usr/local/bin/forge
COPY --from=foundry --chown=node:node /svm /home/node/.svm
COPY --from=build --chown=node:node /repo/contracts ./contracts
COPY --from=build /repo/services/ops/dist ./dist
COPY services/ops/run.sh ./
CMD ["sh", "/app/run.sh"]
