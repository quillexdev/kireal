import { amount0Delta, amount1Delta, nextSqrtPriceFromInput } from "./amounts.ts";
import { curveBuy, curveSell } from "./curve.ts";
import { fail, mulDiv, mulDivUp } from "./int.ts";
import { swapStep } from "./step.ts";
import { sqrtPriceAtTick, tickAtSqrtPrice } from "./ticks.ts";
import { vested } from "./vesting.ts";

export type SolidityType = "uint256" | "uint160" | "uint128" | "uint64" | "uint24" | "int24" | "bool";
export interface Parameter {
  readonly name: string;
  readonly type: SolidityType;
}
export type Value = bigint | boolean;

/** One formula that exists both here and in the KirealMath contract, with the same name and the same types. */
export interface MathCall {
  readonly name: string;
  readonly inputs: readonly Parameter[];
  readonly outputs: readonly Parameter[];
  readonly run: (values: readonly Value[]) => bigint[];
}

const LIMITS: Record<Exclude<SolidityType, "bool">, readonly [bigint, bigint]> = {
  uint256: [0n, (1n << 256n) - 1n],
  uint160: [0n, (1n << 160n) - 1n],
  uint128: [0n, (1n << 128n) - 1n],
  uint64: [0n, (1n << 64n) - 1n],
  uint24: [0n, (1n << 24n) - 1n],
  int24: [-(1n << 23n), (1n << 23n) - 1n],
};
/** Whether Solidity can hold `value` in `type`. */
export function fitsType(type: SolidityType, value: Value): boolean {
  if (type === "bool") return typeof value === "boolean";
  const [low, high] = LIMITS[type];
  return typeof value === "bigint" && value >= low && value <= high;
}

const parameters = (text: string): Parameter[] =>
  text.split(", ").map((part) => {
    const [type, name] = part.split(" ") as [SolidityType, string];
    return { name, type };
  });

function call(
  name: string,
  inputs: string,
  outputs: string,
  work: (n: (i: number) => bigint, b: (i: number) => boolean) => bigint[],
): MathCall {
  const wanted = parameters(inputs);
  return {
    name,
    inputs: wanted,
    outputs: parameters(outputs),
    run(values) {
      if (values.length !== wanted.length) fail("BAD_NUMBER");
      for (const [i, { type }] of wanted.entries()) if (!fitsType(type, values[i] ?? -1n)) fail("BAD_NUMBER");
      const number = (i: number) => {
        const value = values[i];
        return typeof value === "bigint" ? value : fail("BAD_NUMBER");
      };
      return work(number, (i) => values[i] === true);
    },
  };
}

export const MATH_CALLS: readonly MathCall[] = [
  call("mulDiv", "uint256 a, uint256 b, uint256 d", "uint256 result", (n) => [mulDiv(n(0), n(1), n(2))]),
  call("mulDivUp", "uint256 a, uint256 b, uint256 d", "uint256 result", (n) => [mulDivUp(n(0), n(1), n(2))]),
  call("sqrtPriceAtTick", "int24 tick", "uint160 sqrtPrice", (n) => [sqrtPriceAtTick(Number(n(0)))]),
  call("tickAtSqrtPrice", "uint160 sqrtPrice", "int24 tick", (n) => [BigInt(tickAtSqrtPrice(n(0)))]),
  call("amount0Delta", "uint160 a, uint160 b, uint128 liquidity, bool roundUp", "uint256 amount", (n, b) => [
    amount0Delta(n(0), n(1), n(2), b(3)),
  ]),
  call("amount1Delta", "uint160 a, uint160 b, uint128 liquidity, bool roundUp", "uint256 amount", (n, b) => [
    amount1Delta(n(0), n(1), n(2), b(3)),
  ]),
  call(
    "nextSqrtPriceFromInput",
    "uint160 sqrtPrice, uint128 liquidity, uint256 amountIn, bool zeroForOne",
    "uint160 next",
    (n, b) => [nextSqrtPriceFromInput(n(0), n(1), n(2), b(3))],
  ),
  call(
    "swapStep",
    "uint160 sqrtPrice, uint160 target, uint128 liquidity, uint256 amountRemaining, uint24 feePips",
    "uint160 next, uint256 amountIn, uint256 amountOut, uint256 fee",
    (n) => {
      const s = swapStep(n(0), n(1), n(2), n(3), n(4));
      return [s.next, s.amountIn, s.amountOut, s.fee];
    },
  ),
  call(
    "curveBuy",
    "uint256 x, uint256 y, uint256 k, uint256 feeBps, uint256 ethIn",
    "uint256 newX, uint256 newY, uint256 fee, uint256 tokensOut",
    (n) => {
      const t = curveBuy({ x: n(0), y: n(1), k: n(2), feeBps: n(3) }, n(4));
      return [t.x, t.y, t.fee, t.out];
    },
  ),
  call(
    "curveSell",
    "uint256 x, uint256 y, uint256 k, uint256 feeBps, uint256 x0, uint256 tokensIn",
    "uint256 newX, uint256 newY, uint256 fee, uint256 ethOut",
    (n) => {
      const t = curveSell({ x: n(0), y: n(1), k: n(2), feeBps: n(3), x0: n(4) }, n(5));
      return [t.x, t.y, t.fee, t.out];
    },
  ),
  call(
    "vested",
    "uint256 total, uint64 start, uint64 cliff, uint64 duration, uint64 timestamp",
    "uint256 amount",
    (n) => [vested(n(0), n(1), n(2), n(3), n(4))],
  ),
];
