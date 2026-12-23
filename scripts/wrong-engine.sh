# Builds the second engine with one rounding changed: what a pool pays is rounded up instead of down. The suite "faults"
# puts it in the place of the real one (docs/12, F1). It runs on the workbench, started by scripts/ops.mjs.
set -e
D=$(mktemp -d /work/wrong-engine-XXXXXX)
trap 'rm -rf $D' EXIT
cp -r engine/rust "$D/rust"
cd "$D/rust"
sed -i 's/amount1_delta(next, price, liquidity, false)?/amount1_delta(next, price, liquidity, true)?/; s/amount0_delta(price, next, liquidity, false)?/amount0_delta(price, next, liquidity, true)?/' src/step.rs
[ "$(grep -c 'liquidity, true)?$' src/step.rs)" = 4 ]
unset CARGO_TARGET_DIR
cargo build --release --locked 2>&1 | tail -2
P=$(find target -type f -name kireal_engine -path '*release/kireal_engine' | head -1)
echo "WRONG-ENGINE:$(gzip -9c "$P" | base64 -w0)"
sha256sum "$P"
