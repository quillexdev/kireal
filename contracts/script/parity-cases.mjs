// Writes random inputs and the engine's answers to engine/vectors/random/, for MathParity.t.sol and PoolParity.t.sol.
// Every value is one 32-byte word. The same seeds always give the same files:
//   node contracts/script/parity-cases.mjs [math] [pools]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
const E18 = 10n ** 18n;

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

const BITS = { uint256: 256, uint160: 160, uint128: 128, uint64: 64, uint24: 24 };
/** A value of `type`. Sizes are spread evenly, and the edges of the type appear often. */
function any(r, type) {
  if (type === "bool") return r.chance(0.5);
  if (type === "int24") return BigInt(r.int(-(2 ** 23), 2 ** 23 - 1));
  const bits = BigInt(BITS[type]);
  if (r.chance(0.04))
    return r.pick([0n, 1n, 2n, (1n << bits) - 1n, (1n << bits) - 2n, 1n << (bits - 1n), (1n << (bits - 1n)) - 1n]);
  return r.sized(BITS[type]);
}
const price = (r) => {
  if (r.chance(0.05)) return any(r, "uint160");
  if (r.chance(0.2)) return sqrtPriceAtTick(r.int(-887272, 887272)) + r.pick([-1n, 0n, 1n]);
  return MIN_SQRT_PRICE + (r.sized(161, 33) % (MAX_SQRT_PRICE - MIN_SQRT_PRICE));
};
const near = (r, from) =>
  r.chance(0.5) ? price(r) : (from + r.sized(100) * r.pick([1n, -1n]) + (1n << 160n)) % (1n << 160n);
const fee = (r) =>
  r.chance(0.05)
    ? any(r, "uint24")
    : BigInt(r.pick([0, 1, 100, 500, 3000, 10000, 999_999, 1_000_000, r.int(0, 999_999)]));

/** A launch curve somewhere in its life, or complete nonsense. */
function curve(r) {
  if (r.chance(0.2))
    return {
      x: any(r, "uint256"),
      y: any(r, "uint256"),
      k: any(r, "uint256"),
      feeBps: r.sized(16),
      x0: any(r, "uint256"),
    };
  const x0 = r.sized(100, 1);
  const y0 = r.sized(150, 1);
  const k = x0 * y0;
  const x = x0 + r.below(x0 * r.pick([1n, 100n]));
  return { x, y: (k + x - 1n) / x, k, feeBps: BigInt(r.chance(0.02) ? r.int(10_000, 10_002) : r.int(0, 1000)), x0 };
}

const inputs = {
  mulDiv: (r) => [any(r, "uint256"), any(r, "uint256"), any(r, "uint256")],
  mulDivUp: (r) => [any(r, "uint256"), any(r, "uint256"), any(r, "uint256")],
  sqrtPriceAtTick: (r) => [
    BigInt(
      r.chance(0.05)
        ? r.pick([-887273, -887272, 887272, 887273])
        : r.chance(0.05)
          ? r.int(-(2 ** 23), 2 ** 23 - 1)
          : r.int(-887272, 887272),
    ),
  ],
  tickAtSqrtPrice: (r) => [
    r.chance(0.02) ? r.pick([MIN_SQRT_PRICE - 1n, MIN_SQRT_PRICE, MAX_SQRT_PRICE - 1n, MAX_SQRT_PRICE]) : price(r),
  ],
  amount0Delta: (r) => {
    const a = price(r);
    return [a, near(r, a), any(r, "uint128"), r.chance(0.5)];
  },
  amount1Delta: (r) => {
    const a = price(r);
    return [a, near(r, a), any(r, "uint128"), r.chance(0.5)];
  },
  nextSqrtPriceFromInput: (r) => [price(r), any(r, "uint128"), any(r, "uint256"), r.chance(0.5)],
  swapStep: (r) => {
    const a = price(r);
    return [a, near(r, a), any(r, "uint128"), r.chance(0.5) ? r.sized(140) : any(r, "uint256"), fee(r)];
  },
  curveBuy: (r) => {
    const c = curve(r);
    return [c.x, c.y, c.k, c.feeBps, r.chance(0.2) ? any(r, "uint256") : r.sized(100)];
  },
  curveSell: (r) => {
    const c = curve(r);
    const out = c.k / (c.x0 || 1n) - c.y;
    const amount = r.chance(0.2) ? any(r, "uint256") : r.chance(0.3) ? out + r.pick([-1n, 0n, 1n]) : r.below(out + 1n);
    return [c.x, c.y, c.k, c.feeBps, c.x0, amount < 0n ? 0n : amount];
  },
  vested: (r) => {
    if (r.chance(0.2))
      return [any(r, "uint256"), any(r, "uint64"), any(r, "uint64"), any(r, "uint64"), any(r, "uint64")];
    const start = BigInt(r.int(1_500_000_000, 1_900_000_000));
    const duration = r.chance(0.05) ? 0n : r.sized(30);
    const cliff = start + r.below(duration + 1n);
    const time = r.pick([start, cliff, start + duration, start + r.below(2n * duration + 2n)]) + r.pick([-1n, 0n, 1n]);
    return [any(r, "uint256"), start, cliff, duration, time];
  },
};

const P0 = sqrtPriceAtTick(0);
const P60 = sqrtPriceAtTick(-60);
const Y0 = 1_073_000_191n * E18;
const bought = [1_990_000_000_000_000_000n, 539_196_075_879_396_984_924_623_116n, 533_804_115_120_603_015_075_376_884n];
/** The canonical calls of engine/vectors/functions.json. Their answers were fixed before this engine existed. */
const canonical = {
  "sqrtPriceAtTick(-887272)": ["sqrtPriceAtTick", -887272n],
  "sqrtPriceAtTick(-1)": ["sqrtPriceAtTick", -1n],
  "sqrtPriceAtTick(0)": ["sqrtPriceAtTick", 0n],
  "sqrtPriceAtTick(1)": ["sqrtPriceAtTick", 1n],
  "sqrtPriceAtTick(887271)": ["sqrtPriceAtTick", 887271n],
  "sqrtPriceAtTick(887272)": ["sqrtPriceAtTick", 887272n],
  "tickAtSqrtPrice(4295128739)": ["tickAtSqrtPrice", 4295128739n],
  "tickAtSqrtPrice(79228162514264337593543950336)": ["tickAtSqrtPrice", 79228162514264337593543950336n],
  "tickAtSqrtPrice(79228162514264337593543950335)": ["tickAtSqrtPrice", 79228162514264337593543950335n],
  "tickAtSqrtPrice(1461446703485210103287273052203988822378723970341)": [
    "tickAtSqrtPrice",
    1461446703485210103287273052203988822378723970341n,
  ],
  "tickAtSqrtPrice(1461446703485210103287273052203988822378723970342)": [
    "tickAtSqrtPrice",
    1461446703485210103287273052203988822378723970342n,
  ],
  "mulDiv(M,M-1,M)": ["mulDiv", M, M - 1n, M],
  "mulDivUp(1,1,3)": ["mulDivUp", 1n, 1n, 3n],
  "mulDiv(M,2,1)": ["mulDiv", M, 2n, 1n],
  "mulDiv(1,1,0)": ["mulDiv", 1n, 1n, 0n],
  "amount0Delta(tick -60,0,1e18,up)": ["amount0Delta", P60, P0, E18, true],
  "amount0Delta(tick -60,0,1e18,down)": ["amount0Delta", P60, P0, E18, false],
  "amount1Delta(tick -60,0,1e18,up)": ["amount1Delta", P60, P0, E18, true],
  "swapStep(tick 0 -> -60, L 1e18, in 1e15, fee 3000)": ["swapStep", P0, P60, E18, 10n ** 15n, 3000n],
  "swapStep(tick 0 -> -60, L 1e18, in 1e18, fee 3000)": ["swapStep", P0, P60, E18, E18, 3000n],
  "curveBuy(1 ETH)": ["curveBuy", E18, Y0, E18 * Y0, 100n, E18],
  "curveSell(all)": ["curveSell", bought[0], bought[1], E18 * Y0, 100n, E18, bought[2]],
  "curveSell(all+1)": ["curveSell", bought[0], bought[1], E18 * Y0, 100n, E18, bought[2] + 1n],
  "vested(1000,start 100,cliff 200,duration 1000,t 99)": ["vested", 1000n, 100n, 200n, 1000n, 99n],
  "vested(1000,start 100,cliff 200,duration 1000,t 199)": ["vested", 1000n, 100n, 200n, 1000n, 199n],
  "vested(1000,start 100,cliff 200,duration 1000,t 200)": ["vested", 1000n, 100n, 200n, 1000n, 200n],
  "vested(1000,start 100,cliff 200,duration 1000,t 650)": ["vested", 1000n, 100n, 200n, 1000n, 650n],
  "vested(1000,start 100,cliff 200,duration 1000,t 1099)": ["vested", 1000n, 100n, 200n, 1000n, 1099n],
  "vested(1000,start 100,cliff 200,duration 1000,t 1100)": ["vested", 1000n, 100n, 200n, 1000n, 1100n],
};
const labels = {
  swapStep: ["next", "amountIn", "amountOut", "fee"],
  curveBuy: ["x", "y", "fee", "out"],
  curveSell: ["x", "y", "fee", "out"],
};

/** Inputs, whether the engine accepts them, and its answer. */
function row(call, values) {
  let answer;
  try {
    answer = call.run(values);
  } catch (error) {
    if (!(error instanceof KirealError)) throw error;
    return { words: [...values, 0n, ...call.outputs.map(() => 0n)], text: error.code, ok: false };
  }
  const names = labels[call.name];
  const text = names ? names.map((name, i) => `${name}:${answer[i]}`).join(" ") : String(answer[0]);
  return { words: [...values, 1n, ...answer], text, ok: true };
}

function math() {
  const expected = JSON.parse(readFileSync(new URL("functions.json", vectors), "utf8"));
  const missing = expected.filter((v) => !canonical[v.call]).map((v) => v.call);
  if (missing.length > 0 || expected.length !== Object.keys(canonical).length)
    throw new Error(`Not covered: ${missing}`);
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
      const [name, ...values] = canonical[vector.call];
      if (name !== call.name) continue;
      const { words: list, text } = row(call, values);
      if (text !== vector.expect) throw new Error(`${vector.call} gives ${text}, not ${vector.expect}`);
      rows.push(list);
    }
    if (call.name.startsWith("mulDiv")) for (const values of rounding) rows.push(row(call, values).words);
    let refused = 0;
    for (let seed = 1; seed <= RUNS; seed++) {
      const r = random(seed + 10_000_000 * (index + 1));
      const values = inputs[call.name](r);
      if (r.chance(0.01)) {
        // One value that its type can't hold. The ABI decoder and the engine both have to refuse it.
        const i = r.int(0, values.length - 1);
        const { type } = call.inputs[i];
        if (type === "bool") values[i] = 2n;
        else if (type === "int24") values[i] = 1n << 23n;
        else if (type !== "uint256") values[i] = (1n << BigInt(BITS[type])) + r.sized(8);
      }
      const result = row(call, values);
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
