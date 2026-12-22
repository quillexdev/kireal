import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  amount0Delta,
  amount1Delta,
  curveBuy,
  curveSell,
  fitsType,
  KirealError,
  MATH_CALLS,
  MAX_U256,
  mulDiv,
  mulDivUp,
  nextSqrtPriceFromInput,
  sqrtPriceAtTick,
  swapStep,
  tickAtSqrtPrice,
  type Value,
  vested,
} from "./index.ts";

const M = MAX_U256;
const E18 = 10n ** 18n;
const P0 = sqrtPriceAtTick(0);
const P60 = sqrtPriceAtTick(-60);
const start = { x: E18, y: 1073000191n * E18, k: 1073000191n * E18 * E18, feeBps: 100n };
const bought = () => curveBuy(start, E18);
const back = (extra: bigint) => {
  const b = bought();
  return curveSell({ ...start, x: b.x, y: b.y, x0: start.x }, b.out + extra);
};
const trade = (t: { x: bigint; y: bigint; fee: bigint; out: bigint }) => `x:${t.x} y:${t.y} fee:${t.fee} out:${t.out}`;
const step = (amount: bigint) => {
  const s = swapStep(P0, P60, E18, amount, 3000n);
  return `next:${s.next} amountIn:${s.amountIn} amountOut:${s.amountOut} fee:${s.fee}`;
};

const calls: Record<string, () => unknown> = {
  "sqrtPriceAtTick(-887272)": () => sqrtPriceAtTick(-887272),
  "sqrtPriceAtTick(-1)": () => sqrtPriceAtTick(-1),
  "sqrtPriceAtTick(0)": () => sqrtPriceAtTick(0),
  "sqrtPriceAtTick(1)": () => sqrtPriceAtTick(1),
  "sqrtPriceAtTick(887271)": () => sqrtPriceAtTick(887271),
  "sqrtPriceAtTick(887272)": () => sqrtPriceAtTick(887272),
  "tickAtSqrtPrice(4295128739)": () => tickAtSqrtPrice(4295128739n),
  "tickAtSqrtPrice(79228162514264337593543950336)": () => tickAtSqrtPrice(79228162514264337593543950336n),
  "tickAtSqrtPrice(79228162514264337593543950335)": () => tickAtSqrtPrice(79228162514264337593543950335n),
  "tickAtSqrtPrice(1461446703485210103287273052203988822378723970341)": () =>
    tickAtSqrtPrice(1461446703485210103287273052203988822378723970341n),
  "tickAtSqrtPrice(1461446703485210103287273052203988822378723970342)": () =>
    tickAtSqrtPrice(1461446703485210103287273052203988822378723970342n),
  "mulDiv(M,M-1,M)": () => mulDiv(M, M - 1n, M),
  "mulDivUp(1,1,3)": () => mulDivUp(1n, 1n, 3n),
  "mulDiv(M,2,1)": () => mulDiv(M, 2n, 1n),
  "mulDiv(1,1,0)": () => mulDiv(1n, 1n, 0n),
  "amount0Delta(tick -60,0,1e18,up)": () => amount0Delta(P60, P0, E18, true),
  "amount0Delta(tick -60,0,1e18,down)": () => amount0Delta(P60, P0, E18, false),
  "amount1Delta(tick -60,0,1e18,up)": () => amount1Delta(P60, P0, E18, true),
  "swapStep(tick 0 -> -60, L 1e18, in 1e15, fee 3000)": () => step(10n ** 15n),
  "swapStep(tick 0 -> -60, L 1e18, in 1e18, fee 3000)": () => step(E18),
  "curveBuy(1 ETH)": () => trade(bought()),
  "curveSell(all)": () => trade(back(0n)),
  "curveSell(all+1)": () => trade(back(1n)),
  "vested(1000,start 100,cliff 200,duration 1000,t 99)": () => vested(1000n, 100n, 200n, 1000n, 99n),
  "vested(1000,start 100,cliff 200,duration 1000,t 199)": () => vested(1000n, 100n, 200n, 1000n, 199n),
  "vested(1000,start 100,cliff 200,duration 1000,t 200)": () => vested(1000n, 100n, 200n, 1000n, 200n),
  "vested(1000,start 100,cliff 200,duration 1000,t 650)": () => vested(1000n, 100n, 200n, 1000n, 650n),
  "vested(1000,start 100,cliff 200,duration 1000,t 1099)": () => vested(1000n, 100n, 200n, 1000n, 1099n),
  "vested(1000,start 100,cliff 200,duration 1000,t 1100)": () => vested(1000n, 100n, 200n, 1000n, 1100n),
};
const answer = (work: () => unknown): string => {
  try {
    return String(work());
  } catch (error) {
    if (error instanceof KirealError) return error.code;
    throw error;
  }
};

describe("single functions", () => {
  const vectors = JSON.parse(
    readFileSync(new URL("../../../engine/vectors/functions.json", import.meta.url), "utf8"),
  ) as { call: string; expect: string }[];
  it("covers every canonical call", () => {
    expect(Object.keys(calls).sort()).toEqual(vectors.map((v) => v.call).sort());
  });
  it.each(vectors.map((v) => [v.call, v.expect]))("%s", (call, expected) => {
    expect(answer(calls[call] ?? (() => "missing"))).toBe(expected);
  });

  it("refuses inputs that Solidity's math refuses", () => {
    expect(answer(() => sqrtPriceAtTick(887273))).toBe("BAD_TICK");
    expect(answer(() => sqrtPriceAtTick(0.5))).toBe("BAD_TICK");
    expect(answer(() => tickAtSqrtPrice(4295128738n))).toBe("BAD_PRICE");
    expect(answer(() => amount0Delta(0n, P0, 1n, true))).toBe("BAD_PRICE");
    expect(answer(() => nextSqrtPriceFromInput(P0, 0n, 1n, true))).toBe("BAD_PRICE");
    expect(answer(() => nextSqrtPriceFromInput(0n, 1n, 1n, true))).toBe("BAD_PRICE");
    expect(answer(() => nextSqrtPriceFromInput(P0, 1n, 1n << 200n, false))).toBe("OVERFLOW");
    expect(answer(() => nextSqrtPriceFromInput(1n, 1n, M, true))).toBe("OVERFLOW");
    expect(answer(() => swapStep(P0, P60, E18, 1n << 255n, 3000n))).toBe("OVERFLOW");
    expect(answer(() => swapStep(P0, P60, E18, 1n, 1_000_000n))).toBe("BAD_NUMBER");
    expect(answer(() => curveBuy({ ...start, x: 0n }, 1n))).toBe("BAD_CURVE");
    expect(answer(() => curveBuy({ ...start, feeBps: 10_001n }, 1n))).toBe("BAD_CURVE");
    expect(answer(() => curveBuy({ ...start, y: 0n }, 1n))).toBe("BAD_CURVE");
    expect(answer(() => curveBuy({ ...start, feeBps: 0n }, M))).toBe("OVERFLOW");
    expect(answer(() => curveSell({ ...start, x0: 0n }, 1n))).toBe("BAD_CURVE");
    expect(answer(() => curveSell({ ...start, x0: E18 }, M))).toBe("OVERFLOW");
  });

  it("uses both forms of the token0 price", () => {
    // The product fits in 256 bits below this amount and overflows from it on.
    const liquidity = 10n ** 30n;
    const first = (M - (liquidity << 96n)) / P0;
    const below = nextSqrtPriceFromInput(P0, liquidity, first, true);
    const above = nextSqrtPriceFromInput(P0, liquidity, first + 1n, true);
    expect(below).toBe(mulDivUp(liquidity << 96n, P0, (liquidity << 96n) + first * P0));
    const n = liquidity << 96n;
    const d = n / P0 + first + 1n;
    expect(above).toBe((n + d - 1n) / d);
  });
});

describe("the call table", () => {
  it("has the eleven formulas of KirealMath", () => {
    expect(MATH_CALLS.map((c) => c.name)).toEqual([
      "mulDiv",
      "mulDivUp",
      "sqrtPriceAtTick",
      "tickAtSqrtPrice",
      "amount0Delta",
      "amount1Delta",
      "nextSqrtPriceFromInput",
      "swapStep",
      "curveBuy",
      "curveSell",
      "vested",
    ]);
  });
  it("checks types and argument counts", () => {
    const find = (name: string) => MATH_CALLS.find((c) => c.name === name) ?? expect.fail(name);
    const run = (name: string, values: Value[]) => answer(() => find(name).run(values));
    expect(run("mulDiv", [6n, 7n, 2n])).toBe("21");
    expect(run("mulDiv", [6n, 7n])).toBe("BAD_NUMBER");
    expect(run("mulDiv", [6n, 7n, true])).toBe("BAD_NUMBER");
    expect(run("sqrtPriceAtTick", [-1n])).toBe("79224201403219477170569942574");
    expect(run("amount0Delta", [P60, P0, E18, true])).toBe("3004354062741926");
    expect(run("amount0Delta", [P60, P0, 1n << 128n, true])).toBe("BAD_NUMBER");
    expect(fitsType("int24", -(1n << 23n))).toBe(true);
    expect(fitsType("int24", 1n << 23n)).toBe(false);
    expect(fitsType("bool", 1n)).toBe(false);
  });
});
