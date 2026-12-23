# A remote terminal for fast checks. It holds no secrets. See docs/11 section 3.
FROM node:24.24.0-bookworm

ENV DEBIAN_FRONTEND=noninteractive \
    RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo \
    PATH=/opt/cargo/bin:/opt/foundry/bin:/opt/slither/bin:/usr/lib/postgresql/18/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

RUN install -d /usr/share/postgresql-common/pgdg \
 && curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc \
 && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends postgresql-18 python3-venv jq procps \
 && rm -rf /var/lib/apt/lists/*

RUN npm install --global pnpm@12.30.1

ARG FOUNDRY_VERSION=v1.11.0
ARG FOUNDRY_SHA256=efd0d8fedb6d8d07c33a66ce3743fe146b63d5f7f673f3e5b77538a0e9088b99
RUN mkdir -p /opt/foundry/bin \
 && curl -fsSL -o /tmp/foundry.tar.gz "https://github.com/foundry-rs/foundry/releases/download/${FOUNDRY_VERSION}/foundry_${FOUNDRY_VERSION}_linux_amd64.tar.gz" \
 && echo "${FOUNDRY_SHA256}  /tmp/foundry.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/foundry.tar.gz -C /opt/foundry/bin \
 && rm /tmp/foundry.tar.gz \
 && forge --version

ARG RUSTUP_SHA256=dd881cd289f588cae10e098b675fe77e2dc66cba7246a2ef2381f33a0f363c13
RUN curl -fsSL -o /tmp/rustup-init https://static.rust-lang.org/rustup/archive/1.29.4/x86_64-unknown-linux-gnu/rustup-init \
 && echo "${RUSTUP_SHA256}  /tmp/rustup-init" | sha256sum -c - \
 && chmod +x /tmp/rustup-init \
 && /tmp/rustup-init -y --no-modify-path --profile minimal --default-toolchain 1.100.1 --component clippy,rustfmt \
 && rm /tmp/rustup-init \
 && rustup target add x86_64-unknown-linux-musl \
 && cargo --version

# solc for forge, and the same binary for Slither
ARG SOLC_SHA256=f3e987dc6ecebd4bd350c48edcbc320b46cf9e3109bd3fc3d88f1acaf4c428f7
RUN mkdir -p /root/.svm/0.8.30 \
 && curl -fsSL -o /root/.svm/0.8.30/solc-0.8.30 "https://binaries.soliditylang.org/linux-amd64/solc-linux-amd64-v0.8.30+commit.73712a01" \
 && echo "${SOLC_SHA256}  /root/.svm/0.8.30/solc-0.8.30" | sha256sum -c - \
 && chmod +x /root/.svm/0.8.30/solc-0.8.30 \
 && ln -s /root/.svm/0.8.30/solc-0.8.30 /usr/local/bin/solc

RUN python3 -m venv /opt/slither && /opt/slither/bin/pip install --no-cache-dir slither-analyzer==0.11.6 && slither --version

# Browsers to look at the website with. The acceptance suites have a Chromium of their own, in ops. Firefox and WebKit,
# the engine of Safari, are for scripts/browsers.mjs.
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/browsers
RUN npx --yes playwright@1.66.1 install --with-deps --only-shell chromium firefox webkit && rm -rf /var/lib/apt/lists/*

# Every remote session leaves processes behind. Only an init collects them, and at 1,000 the container is full.
RUN apt-get update && apt-get install -y --no-install-recommends tini && rm -rf /var/lib/apt/lists/*

COPY services/workbench/run.mjs /opt/run.mjs
CMD ["tini", "--", "node", "/opt/run.mjs", "serve"]
