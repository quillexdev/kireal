# The private chain of the rehearsal environment. Nothing on it has any value. The only secret here is the words of the
# chain's own accounts, which it makes itself and keeps on its volume, and they only work on this chain (D-106).
FROM node:24.24.0-bookworm-slim AS foundry
ARG FOUNDRY_VERSION=v1.11.0
ARG FOUNDRY_SHA256=efd0d8fedb6d8d07c33a66ce3743fe146b63d5f7f673f3e5b77538a0e9088b99
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
 && curl -fsSL -o /tmp/foundry.tar.gz "https://github.com/foundry-rs/foundry/releases/download/${FOUNDRY_VERSION}/foundry_${FOUNDRY_VERSION}_linux_amd64.tar.gz" \
 && echo "${FOUNDRY_SHA256}  /tmp/foundry.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/foundry.tar.gz -C /usr/local/bin anvil \
 && anvil --version

FROM node:24.24.0-bookworm-slim
ENV NODE_ENV=production
COPY --from=foundry /usr/local/bin/anvil /usr/local/bin/anvil
WORKDIR /app
COPY services/chain/fault-proxy.mjs ./
# Railway mounts volumes as root. The chain itself runs as an ordinary user.
CMD ["sh", "-c", "mkdir -p /data && chown -R node:node /data && exec setpriv --reuid=node --regid=node --init-groups env HOME=/tmp node fault-proxy.mjs"]
