import { type Address, KirealError } from "@kireal/engine";
import { encodeAbiParameters, encodeDeployData, parseAbiParameters } from "viem";
import { describe, expect, it } from "vitest";
import { trialSalesAbi } from "./abis.ts";
import { ETH, MAINNET } from "./config.ts";
import { root } from "./hooked.ts";
import { BlockReader } from "./multicall.ts";
import { burnGas, FakeUniswap, nodeError, type Quote, Revert, useGas } from "./testing.ts";
import { TRIAL_SALES } from "./trial-code.ts";
import { trySales } from "./trials.ts";

const TOKEN = `0x${"5e".repeat(20)}` as Address;
const HOOK = `0x${"c0".repeat(18)}0080` as Address;

/** Pools without liquidity, whose hooks answer like this. */
function setup(answers: readonly { quote?: Quote; pays?: Quote }[]) {
  const world = new FakeUniswap();
  const pools = answers.map(({ quote, pays }, i) => {
    const pool = world.addV4(
      { currency0: ETH, currency1: TOKEN, fee: 100 + i, hooks: HOOK },
      { spacing: 60, sqrtPrice: 1n << 96n, positions: [] },
    );
    if (quote) world.quotes.set(pool.id, quote);
    if (pays) world.pays.set(pool.id, pays);
    return pool;
  });
  const attempt = (amounts: readonly bigint[], most?: number) =>
    trySales(
      new BlockReader(world.chain.client, 7n),
      MAINNET.uniswap,
      pools.map((pool) => amounts.map((amount) => ({ pool, zeroForOne: false, amount }))),
      most,
    );
  return { world, attempt };
}
const refuse: Quote = () => {
  throw new Revert("0xdeadbeef");
};
const half: Quote = (amount) => amount / 2n;
/** Pays half, and needs this much gas for it. */
const slow = (gas: number): Quote => {
  return (amount) => {
    useGas(gas);
    return amount / 2n;
  };
};
const codeOf = (work: Promise<unknown>) =>
  work.then(
    () => "no error",
    (error) => (error instanceof KirealError ? error.code : String(error)),
  );

describe("trial sales", () => {
  it("say for each sale what arrives, or why nothing does, at the reader's block", async () => {
    const { world, attempt } = setup([
      { quote: half },
      // Without a rule for the hook, the pool itself decides, and nobody buys there.
      {},
      { quote: refuse },
      { quote: half, pays: refuse },
      { quote: half, pays: (amount) => (amount === 20n ? 10n : 1n) },
      { quote: () => 0n },
    ]);
    expect(await attempt([20n, 40n])).toEqual([
      [10n, 20n],
      ["dry", "dry"],
      ["refused", "refused"],
      ["refused", "refused"],
      [10n, "refused"],
      [0n, 0n],
    ]);
    expect(world.chain.requests).toEqual([{ method: "eth_call", block: 7n, calls: 12 }]);
    expect(await attempt([])).toEqual(Array(6).fill([]));
  });

  it("have a limit for the gas of each one, and what needs more counts as refused", async () => {
    // The quoter's answer takes 6 gas itself.
    const { attempt } = setup([{ quote: slow(4_999_994) }, { quote: slow(4_999_995) }, { quote: burnGas }]);
    expect(await attempt([20n])).toEqual([[10n], ["refused"], ["refused"]]);
  });

  it("go on in other requests at once when the gas of one is used up", async () => {
    // Two times four million for each sale, so there is only room for a few of them in one request.
    const { world, attempt } = setup(Array.from({ length: 10 }, () => ({ quote: slow(4_000_000) })));
    expect(await attempt([20n, 40n])).toEqual(Array(10).fill([10n, 20n]));
    // The first one was enough for five, so the others get five each.
    expect(world.chain.requests.map(({ calls }) => calls)).toEqual([20, 5, 5, 5]);
    // A node that gives a call less gas needs more requests, and the answers stay the same.
    world.chain.mostGas = 16_000_000;
    expect(await attempt([20n, 40n])).toEqual(Array(10).fill([10n, 20n]));
  });

  it("aren't all tried if that takes more requests than it may, and the first ones come first", async () => {
    const { world, attempt } = setup(Array.from({ length: 10 }, () => ({ quote: slow(4_000_000) })));
    const pays = Array(5).fill([10n, 20n]);
    expect(await attempt([20n, 40n], 2)).toEqual([...pays, ...Array(5).fill(["untried", "untried"])]);
    expect(await attempt([20n, 40n], 3)).toEqual([
      ...pays,
      ...Array(2).fill([10n, 20n]),
      [10n, "untried"],
      ...Array(2).fill(["untried", "untried"]),
    ]);
    expect(await attempt([20n, 40n], 4)).toEqual(Array(10).fill([10n, 20n]));
    expect(world.chain.requests).toHaveLength(2 + 3 + 4);
  });

  it("give the same answers wherever they are split into requests", async () => {
    // The pool in the middle uses up its gas at the third size, and would pay again at the fifth.
    const greedy: Quote = (amount) => (amount === 60n || amount === 80n ? burnGas() : amount / 2n);
    for (const before of [0, 1, 23, 24, 25, 26, 60]) {
      const { attempt } = setup([
        ...Array.from({ length: before }, () => ({ quote: half })),
        { quote: greedy },
        { quote: half },
      ]);
      const trials = await attempt([20n, 40n, 60n, 80n, 100n, 120n]);
      const all = [10n, 20n, 30n, 40n, 50n, 60n];
      expect(trials).toEqual([
        ...Array.from({ length: before }, () => all),
        [10n, 20n, ...Array(4).fill("refused")],
        all,
      ]);
    }
  });

  it("fail with the node, or if it can't run them at all", async () => {
    const { world, attempt } = setup([{ quote: half }]);
    // Not even one sale fits in here.
    world.chain.mostGas = 8_000_000;
    expect(await codeOf(attempt([20n]))).toBe("UPSTREAM_UNAVAILABLE");
    world.chain.mostGas = 50_000_000;
    world.chain.before = () => {
      throw nodeError(-32000, "header not found");
    };
    expect(await codeOf(attempt([20n]))).toMatch(/header not found/);
    world.chain.before = () => {
      throw nodeError(-32000, "execution reverted");
    };
    expect(await codeOf(attempt([20n]))).toBe("UPSTREAM_UNAVAILABLE");
  });

  it("aren't believed if the answer makes no sense", async () => {
    const answers = (words: readonly bigint[]) => encodeAbiParameters(parseAbiParameters("uint256[]"), [words]);
    const paid = (1n << 248n) + 5n;
    for (const [data, wanted] of [
      [answers([paid]), "no error"],
      // Nothing was tried, something else came back, or there are more answers than sales.
      [answers([0n]), "UPSTREAM_UNAVAILABLE"],
      [answers([]), "UPSTREAM_UNAVAILABLE"],
      ["0x", "UPSTREAM_UNAVAILABLE"],
      ["0x1234", "UPSTREAM_UNAVAILABLE"],
      [answers([paid, paid]), "UPSTREAM_UNAVAILABLE"],
      [answers([5n << 248n]), "Error: Nobody knows the answer"],
      [answers([5n]), "Error: Nobody knows the answer"],
    ] as const) {
      const { world, attempt } = setup([{ quote: half }]);
      world.chain.client.call = async () => ({ data });
      expect(await codeOf(attempt([20n]))).toContain(wanted);
    }
  });

  it("fit into what nodes take as the code of a new contract", () => {
    // EIP-3860 allows 49,152 bytes. A request has at most 150 sales.
    const pool = { currency0: ETH, currency1: TOKEN, fee: 3000, tickSpacing: 60, hooks: HOOK };
    const sales = Array.from({ length: 150 }, () => ({ pool, zeroForOne: true, amount: 1n }));
    const args = [MAINNET.uniswap.poolManager, MAINNET.uniswap.v4Quoter, 1n << 200n, sales] as const;
    const data = encodeDeployData({ abi: trialSalesAbi, bytecode: TRIAL_SALES, args });
    expect(data.length / 2).toBeLessThan(49_152);
  });
});

describe("root", () => {
  it("is the largest number whose square isn't larger", () => {
    const numbers = [0n, 1n, 2n, 3n, 4n, 15n, 16n, 17n, 99n, 100n];
    for (let bits = 5n; bits <= 330n; bits += 5n) {
      const half = (1n << (bits / 2n)) + bits;
      numbers.push(1n << bits, (1n << bits) - 1n, half * half, half * half - 1n, half * half + 1n);
    }
    for (const n of numbers) {
      const found = root(n);
      expect(found * found <= n && (found + 1n) * (found + 1n) > n, `${n}`).toBe(true);
    }
  });
});
