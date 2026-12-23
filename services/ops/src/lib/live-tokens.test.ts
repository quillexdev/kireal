import { ETH } from "@kireal/chain";
import type { Address } from "@kireal/engine";
import { describe, expect, it } from "vitest";
import { type Candidate, choose } from "./live-tokens.ts";

const address = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
/** The deepest pool belongs to the largest number. */
const v3 = (n: number): Candidate => ({
  ...{ token: address(n), quote: "ETH", depth: BigInt(n) },
  pool: { kind: "v3", tokenIn: address(n), tokenOut: address(0xeee), fee: 3_000 },
});
const v4 = (n: number, hooks: Address = ETH): Candidate => ({
  ...{ token: address(n), quote: "ETH", depth: BigInt(n) },
  pool: {
    kind: "v4",
    key: { currency0: ETH, currency1: address(n), fee: 3_000, tickSpacing: 60, hooks },
    zeroForOne: false,
  },
});
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const known = (...numbers: number[]) => new Set(numbers.map(address));
const numbers = (tokens: readonly { readonly token: Address }[]) => tokens.map(({ token }) => Number(token));

describe("the tokens of the live suite", () => {
  it("are ones without a report, as long as there are enough", () => {
    const { v3: chosen } = choose(range(1, 100).map(v3), [], known(...range(1, 90)), 10);
    expect(numbers(chosen).toSorted((a, b) => a - b)).toEqual(range(91, 100));
    expect(chosen.every(({ isNew }) => isNew)).toBe(true);
  });

  it("only have a report already if there aren't enough others, and then they come last", () => {
    const { v3: chosen } = choose(range(1, 30).map(v3), [], known(...range(1, 26)), 10);
    expect(numbers(chosen.slice(0, 4)).toSorted((a, b) => a - b)).toEqual([27, 28, 29, 30]);
    expect(chosen.map(({ isNew }) => isNew)).toEqual([...Array(4).fill(true), ...Array(6).fill(false)]);
    expect(new Set(numbers(chosen)).size).toBe(10);
  });

  it("have pools of every depth, also the first few", () => {
    const { v3: chosen } = choose(range(1, 100).map(v3), [], known(), 20);
    expect(chosen).toHaveLength(20);
    for (const some of [chosen, chosen.slice(0, 5)]) {
      expect(Math.max(...numbers(some))).toBeGreaterThan(80);
      expect(Math.min(...numbers(some))).toBeLessThan(30);
    }
  });

  it("appear once, and a hook only counts if it has a say in swaps", () => {
    const before = address(1 << 13);
    const inSwaps = address(1 << 7);
    const chosen = choose(
      [v3(1), v3(1), v3(2)],
      [v4(2), v4(3), v4(4, before), v4(5, inSwaps), v4(3, inSwaps)],
      known(),
      9,
    );
    expect([numbers(chosen.v3), numbers(chosen.v4), numbers(chosen.hooked)]).toEqual([[2, 1], [4, 3], [5]]);
  });
});
