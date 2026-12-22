// Random but repeatable arguments for the eleven formulas of KirealMath. The contracts and the second engine are both
// compared with the TypeScript engine on them.
import { MATH_CALLS, MAX_SQRT_PRICE, MIN_SQRT_PRICE, sqrtPriceAtTick } from "../../packages/engine/src/index.ts";
import { random } from "../vectors/random.mjs";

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

/** Arguments for the formula at `index` of MATH_CALLS. In one of 100, a value doesn't fit in its type. */
export function randomArguments(index, seed) {
  const call = MATH_CALLS[index];
  const r = random(seed + 10_000_000 * (index + 1));
  const values = inputs[call.name](r);
  if (r.chance(0.01)) {
    const i = r.int(0, values.length - 1);
    const { type } = call.inputs[i];
    if (type === "bool") values[i] = 2n;
    else if (type === "int24") values[i] = 1n << 23n;
    else if (type !== "uint256") values[i] = (1n << BigInt(BITS[type])) + r.sized(8);
  }
  return values;
}

/** The formula and the arguments of a line such as "mulDiv 7 3 2". */
export function parseCall(line) {
  const [name, ...words] = line.split(" ");
  const call = MATH_CALLS.find((c) => c.name === name);
  if (!call) throw new Error(`${name} isn't a formula`);
  return { call, values: words.map((word) => (word === "true" ? true : word === "false" ? false : BigInt(word))) };
}
