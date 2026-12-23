#!/usr/bin/env bash
# Builds the Rattle toolchain from source, one resumable step at a time. See docs/05 section 4.
# It measures the machine first. The bootstrap needs 32 GiB of memory, so on a smaller machine it says so and stops.
set -euo pipefail

COMMIT=3237c1496bb7566637d2bacf51c67d8c984d4e56
ROOT=${FORGE_ROOT:-/forge}
# This version and its SHA-256 belong together, so neither can be changed from outside.
BAZELISK_VERSION=v1.27.0
BAZELISK_SHA256=e1508323f347ad1465a887bc5d2bfb91cffc232d11e8e997b623227c6b32fb76
# 12 hours, in seconds. A bootstrap that hangs would cost money until somebody looks.
BOOTSTRAP_LIMIT=43200

say() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*"; }
step() { # name, command... : skipped when its mark exists
  local name=$1 code; shift
  if [ -e "$ROOT/marks/$name" ]; then say "skip $name"; return; fi
  say "start $name"
  # Not as the condition of an `if`: bash ignores `set -e` in there, and a step would go on after a command that failed.
  set +e
  (set -e; "$@") >"$ROOT/logs/$name.log" 2>&1
  code=$?
  set -e
  if [ "$code" -ne 0 ]; then say "failed $name"; tail -n 60 "$ROOT/logs/$name.log"; return "$code"; fi
  touch "$ROOT/marks/$name"; say "done $name"
}

cgroup_memory() {
  local v=max
  if [ -r /sys/fs/cgroup/memory.max ]; then v=$(cat /sys/fs/cgroup/memory.max)
  elif [ -r /sys/fs/cgroup/memory/memory.limit_in_bytes ]; then v=$(cat /sys/fs/cgroup/memory/memory.limit_in_bytes); fi
  local total; total=$(awk '/MemTotal/ {printf "%d", $2 * 1024}' /proc/meminfo)
  if [ "$v" = max ] || [ "$v" -gt "$total" ]; then echo "$total"; else echo "$v"; fi
}
cgroup_cpus() {
  local n; n=$(nproc)
  if [ -r /sys/fs/cgroup/cpu.max ]; then
    read -r quota period < /sys/fs/cgroup/cpu.max
    if [ "$quota" != max ]; then n=$(( quota / period )); fi
  fi
  echo "$n"
}
cpu_flags() { grep -m1 '^flags' /proc/cpuinfo; }

bazelisk() {
  curl -fsSL -o "$ROOT/bin/bazel.new" "https://github.com/bazelbuild/bazelisk/releases/download/${BAZELISK_VERSION}/bazelisk-linux-amd64"
  echo "$BAZELISK_SHA256  $ROOT/bin/bazel.new" | sha256sum -c -
  chmod +x "$ROOT/bin/bazel.new"
  mv "$ROOT/bin/bazel.new" "$ROOT/bin/bazel"
  bazel version
}
source_tree() {
  rm -rf "$ROOT/src/rattle"
  git clone --quiet https://github.com/anthropics/rattle "$ROOT/src/rattle"
  git -C "$ROOT/src/rattle" checkout --quiet "$COMMIT"
  [ "$(git -C "$ROOT/src/rattle" rev-parse HEAD)" = "$COMMIT" ]
}
musl() { cd "$ROOT/src/rattle/antt"; rustup target add x86_64-unknown-linux-musl; }
bootstrap() {
  local code=0 started=$SECONDS
  cd "$ROOT/src/rattle/rattle"
  timeout --kill-after=5m "$BOOTSTRAP_LIMIT" ./bootstrap.sh || code=$?
  if [ $(( SECONDS - started )) -ge "$BOOTSTRAP_LIMIT" ]; then
    say "The bootstrap was stopped, because it may take $(date -u -d "@$BOOTSTRAP_LIMIT" +%T) at most."
  fi
  return "$code"
}
smoke() { cd "$ROOT/src/rattle/rattle"; [ "$(echo hello | bazel run //tests/programs/cat)" = hello ]; }
keep() {
  rm -rf "$ROOT/toolchain/rattle"
  cp -a "$ROOT/src/rattle/rattle/build/rattle" "$ROOT/toolchain/"
  cd "$ROOT/toolchain"
  find rattle -type f -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS
}

main() {
  mkdir -p "$ROOT"/{logs,marks,src,toolchain,artifacts,bin}
  local memory_gib cpus disk_gb flags f missing="" attempts
  memory_gib=$(( $(cgroup_memory) / 1073741824 ))
  cpus=$(cgroup_cpus)
  disk_gb=$(df -BG --output=avail "$ROOT" | tail -n 1 | tr -dc 0-9)
  flags=$(cpu_flags)
  for f in avx2 bmi2 fma; do grep -qw "$f" <<<"$flags" || missing="$missing $f"; done
  say "machine: ${cpus} vCPU, ${memory_gib} GiB memory, ${disk_gb} GB free disk, missing CPU features:${missing:- none}"

  if [ -n "$missing" ] || [ "$memory_gib" -lt 20 ] || [ "$cpus" -lt 12 ]; then
    say "RESULT: L0. This machine can't build the toolchain. That needs 12 cores and 32 GiB of memory, and isn't tried with less than 20 GiB. The Rust engine is used."
    return
  fi

  export RUSTUP_HOME="$ROOT/rustup" CARGO_HOME="$ROOT/cargo" PATH="$ROOT/bin:$ROOT/cargo/bin:$PATH"
  step rustup rustup-init -y --no-modify-path --profile minimal
  step bazelisk bazelisk
  step source source_tree
  step musl musl
  attempts=$(cat "$ROOT/marks/attempts" 2>/dev/null || echo 0)
  if [ ! -e "$ROOT/marks/bootstrap" ] && [ "$attempts" -ge 1 ] && [ "$memory_gib" -lt 32 ]; then
    say "RESULT: L0. The one attempt allowed on a machine with less than 32 GiB has been used."
    return
  fi
  echo $(( attempts + 1 )) > "$ROOT/marks/attempts"
  step bootstrap bootstrap
  step smoke smoke
  step keep keep
  say "RESULT: TOOLCHAIN. $(sha256sum "$ROOT/toolchain/SHA256SUMS" | cut -d' ' -f1)"
}
# A test reads this file for its functions, and gives them another machine. A script that comes through the input, as
# over SSH, has no file.
if [ "${BASH_SOURCE[0]:-$0}" = "$0" ]; then main; fi
