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
  ) as { call: string; run: string; expect: string }[];
  it("covers every canonical call", () => {
    expect(vectors).toHaveLength(29);
  });
  it.each(vectors.map((v) => [v.call, v.run, v.expect] as const))("%s", (_, line, expected) => {
    const [name, ...words] = line.split(" ");
    const call = MATH_CALLS.find((c) => c.name === name) ?? expect.fail(`${name} isn't a formula`);
    const values = words.map((word) => (word === "true" ? true : word === "false" ? false : BigInt(word)));
    // The specification labels some answers, such as "next:".
    expect(answer(() => call.run(values).join(" "))).toBe(expected.replaceAll(/\w+:/g, ""));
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
