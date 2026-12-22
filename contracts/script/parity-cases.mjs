// Writes random inputs and the engine's answers to engine/vectors/random/, for MathParity.t.sol and PoolParity.t.sol.
// Every value is one 32-byte word. The same seeds always give the same files:
//   node contracts/script/parity-cases.mjs [math] [pools]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseCall, randomArguments } from "../../engine/parity/random-calls.mjs";
import { random } from "../../engine/vectors/random.mjs";
import {
  amount0Delta,
  amount1Delta,
  KirealError,
  MATH_CALLS,
  MAX_SQRT_PRICE,
  MIN_SQRT_PRICE,
  sell,
  sqrtPriceAtTick,
  tickAtSqrtPrice,
} from "../../packages/engine/src/index.ts";

const vectors = new URL("../../engine/vectors/", import.meta.url);
const target = new URL("random/", vectors);
const RUNS = 10_000;
const M = (1n << 256n) - 1n;

/** Joins values as 32-byte words. Negative numbers become two's complement, as in the ABI. */
function words(values) {
  const bytes = Buffer.alloc(values.length * 32);
  for (const [i, value] of values.entries()) {
    const word = BigInt(value);
    bytes.write((word < 0n ? word + M + 1n : word).toString(16).padStart(64, "0"), i * 32, "hex");
  }
  return bytes;
}

// ---------------------------------------------------------------------------------------------------- single formulas

/** Inputs, whether the engine accepts them, and its answer. */
function row(call, values) {
  let answer;
  try {
    answer = call.run(values);
  } catch (error) {
    if (!(error instanceof KirealError)) throw error;
    return { words: [...values, 0n, ...call.outputs.map(() => 0n)], text: error.code, ok: false };
  }
  return { words: [...values, 1n, ...answer], text: answer.join(" "), ok: true };
}

function math() {
  const expected = JSON.parse(readFileSync(new URL("functions.json", vectors), "utf8"));
  // Products just above a multiple of 2^256, where rounding up is what overflows.
  const rounding = [
    [535006138814359n, 432862656469423142931042426214547535783388063929571229938474969n, 2n],
    [M, M, M],
    [M, M, M - 1n],
    [M, 1n, 1n],
    [0n, M, 0n],
  ];
  for (const [index, call] of MATH_CALLS.entries()) {
    const rows = [];
    for (const vector of expected) {
      const { call: wanted, values } = parseCall(vector.run);
      if (wanted !== call) continue;
      const { words: list, text } = row(call, values);
      // The specification writes labels, such as "next:".
      const answer = vector.expect.replaceAll(/\w+:/g, "");
      if (text !== answer) throw new Error(`${vector.call} gives ${text}, not ${answer}`);
      rows.push(list);
    }
    if (call.name.startsWith("mulDiv")) for (const values of rounding) rows.push(row(call, values).words);
    let refused = 0;
    for (let seed = 1; seed <= RUNS; seed++) {
      const result = row(call, randomArguments(index, seed));
      if (!result.ok) refused++;
      rows.push(result.words);
    }
    writeFileSync(new URL(`math-${call.name}.bin`, target), Buffer.concat(rows.map(words)));
    console.log(`${call.name}: ${rows.length} inputs, ${refused} of the random ones refused`);
  }
}

// -------------------------------------------------------------------------------------------------------- whole pools

const POOLS = 200;
const PARTS = 4;
const MAX_I128 = (1n << 127n) - 1n;

/** A pool of random positions, and up to four sales one after another with the engine's answers. */
function pool(seed, kind, spacings) {
  const r = random(seed + (kind === "v3" ? 200_000_000 : 300_000_000));
  let [lpFee, spacing] = r.pick([
    [100, 1],
    [500, 10],
    [3000, 60],
    [10000, 200],
  ]);
  if (r.chance(0.4)) {
    lpFee = r.pick([0, 1, 999_999, r.int(0, 999_999), r.int(0, 50_000)]);
    spacing = r.pick([1, 2, 7, 100, 2000, kind === "v3" ? 16383 : 32767, r.int(1, 1000)]);
  }
  // A v3 factory gives each fee one spacing for good.
  if (kind === "v3") {
    spacing = spacings.get(lpFee) ?? spacing;
    spacings.set(lpFee, spacing);
  }
  const edge = Math.floor(887272 / spacing);
  const reach = r.pick([2000, 60_000, 300_000, 800_000]);
  let tick = r.int(-reach, reach);
  const low = sqrtPriceAtTick(tick);
  const start = r.chance(0.25) ? low : low + r.below(sqrtPriceAtTick(tick + 1) - low);
  tick = tickAtSqrtPrice(start);

  const positions = [];
  const net = new Map();
  const center = Math.floor(tick / spacing);
  for (let n = r.pick([0, 1, 2, 3, 5, 8]); n > 0; n--) {
    const half = r.pick([1, 5, 60, 700, edge]);
    const middle = Math.max(-edge, Math.min(edge, center + r.int(-half, half)));
    const lower = Math.max(-edge, middle - r.int(1, half));
    const upper = Math.min(edge, middle + r.int(1, half));
    if (lower >= upper) continue;
    const [a, b] = [sqrtPriceAtTick(lower * spacing), sqrtPriceAtTick(upper * spacing)];
    let at = start;
    if (at < a) at = a;
    else if (at > b) at = b;
    let liquidity = r.sized(100, 10);
    // v4 keeps the amounts of every action in 128 bits.
    while (
      kind === "v4" &&
      (amount0Delta(at, b, liquidity, true) > MAX_I128 / 4n || amount1Delta(a, at, liquidity, true) > MAX_I128 / 4n)
    )
      liquidity >>= 8n;
    if (liquidity === 0n) continue;
    positions.push([lower * spacing, upper * spacing, liquidity]);
    net.set(lower * spacing, (net.get(lower * spacing) ?? 0n) + liquidity);
    net.set(upper * spacing, (net.get(upper * spacing) ?? 0n) - liquidity);
  }
  const ticks = [...net].map(([t, change]) => ({ tick: t, net: change })).sort((x, y) => x.tick - y.tick);

  // v3 hides its protocol fee inside the pool's fee. v4 adds its own on top, for each direction.
  const shared = r.chance(0.3);
  let protocol = [0, 0].map(() => (shared ? (kind === "v3" ? r.int(4, 10) : r.int(0, 1000)) : 0));
  const whole = (p) => (kind === "v3" ? lpFee : p + lpFee - Math.floor((p * lpFee) / 1_000_000));
  // Reports leave out pools that keep everything as a fee. PoolParity.t.sol shows that those never pay anything.
  if (protocol.some((p) => whole(p) >= 1_000_000)) protocol = [0, 0];
  const total = protocol.map((p) => BigInt(whole(p)));
  const native = kind === "v4" && r.chance(0.4);
  const counting = kind === "v4" && r.chance(0.25);

  let state = {
    sqrtPrice: start,
    tick,
    liquidity: ticks.filter((t) => t.tick <= tick).reduce((sum, t) => sum + t.net, 0n),
  };
  const sales = [];
  for (let n = r.int(1, 4); n > 0; n--) {
    let down = r.chance(0.5);
    // Nothing more can go in at the end of the price range, and Uniswap refuses to start there.
    if (state.sqrtPrice === MIN_SQRT_PRICE + 1n) down = false;
    if (state.sqrtPrice === MAX_SQRT_PRICE - 1n) down = true;
    const amount = r.sized(r.pick(kind === "v3" ? [60, 100, 140, 180] : [60, 90, 110, 126]), 1);
    const sale = sell(
      {
        ...state,
        kind,
        id: "0x",
        zeroForOne: down,
        fee: total[down ? 0 : 1],
        spacing,
        ticks: ticks.filter((t) => (down ? t.tick <= state.tick : t.tick > state.tick)),
      },
      amount,
    );
    if (kind === "v4" && (sale.used > MAX_I128 || sale.out > MAX_I128)) break;
    state = { sqrtPrice: sale.state.sqrtPrice, tick: sale.state.tick, liquidity: sale.state.liquidity };
    const inRange = ticks.filter((t) => t.tick <= state.tick).reduce((sum, t) => sum + t.net, 0n);
    if (inRange !== state.liquidity) throw new Error(`Seed ${seed}: the liquidity doesn't match the positions`);
    sales.push([down, amount, sale.used, sale.out, state.sqrtPrice, state.tick, state.liquidity]);
  }
  return [
    lpFee,
    spacing,
    start,
    ...protocol,
    native,
    counting,
    positions.length,
    ...positions.flat(),
    sales.length,
    ...sales.flat(),
  ];
}

function pools() {
  for (const kind of ["v3", "v4"]) {
    const totals = { sales: 0, used: 0, drained: 0 };
    for (let part = 1; part <= PARTS; part++) {
      const spacings = new Map([
        [500, 10],
        [3000, 60],
        [10000, 200],
      ]);
      const list = [];
      for (let seed = part; seed <= POOLS; seed += PARTS) list.push(pool(seed, kind, spacings));
      writeFileSync(new URL(`pools-${kind}-${part}.bin`, target), words([list.length, ...list.flat()]));
      for (const values of list) {
        const at = 8 + 3 * values[7];
        for (let i = 0; i < values[at]; i++) {
          const [, amount, used] = values.slice(at + 1 + 7 * i);
          totals.sales++;
          if (used > 0n) totals.used++;
          if (used < amount) totals.drained++;
        }
      }
    }
    console.log(`${kind}: ${POOLS} pools, ${JSON.stringify(totals)}`);
  }
}

mkdirSync(target, { recursive: true });
const only = process.argv.slice(2);
if (only.length === 0 || only.includes("math")) math();
if (only.length === 0 || only.includes("pools")) pools();
