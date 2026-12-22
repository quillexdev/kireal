# Builds the Rattle toolchain, and later the proved engine. It holds no secrets. See docs/05 section 4.
FROM debian:bookworm

RUN apt-get update \
 && apt-get install -y --no-install-recommends bash build-essential ca-certificates clang curl git jq lld procps python3 unzip xz-utils zip \
 && rm -rf /var/lib/apt/lists/*

ARG RUSTUP_SHA256=dd881cd289f588cae10e098b675fe77e2dc66cba7246a2ef2381f33a0f363c13
RUN curl -fsSL -o /tmp/rustup-init https://static.rust-lang.org/rustup/archive/1.29.4/x86_64-unknown-linux-gnu/rustup-init \
 && echo "${RUSTUP_SHA256}  /tmp/rustup-init" | sha256sum -c - \
 && chmod +x /tmp/rustup-init && mv /tmp/rustup-init /usr/local/bin/rustup-init

COPY services/rattle-forge/forge.sh /opt/forge.sh
CMD ["bash", "/opt/forge.sh"]
