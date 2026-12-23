import type { Report } from "@kireal/api/schemas";
import { DEAD, ETH, isRefusal, type QuoteAsset, stateViewAbi, v3PoolAbi } from "@kireal/chain";
import {
  type Address,
  computeReport,
  type Hex,
  parseSnapshot,
  SIZES,
  spotValue,
  sqrtPriceAtTick,
  vested,
} from "@kireal/engine";
import { decodeFunctionResult, encodeFunctionData } from "viem";
import type { OpsContext } from "../context.ts";
import { Api, Refused } from "../lib/api.ts";
import { chainClock } from "../lib/clock.ts";
import { withFaults } from "../lib/faults.ts";
import { topUp } from "../lib/funding.ts";
import { type HookName, infraSteps } from "../lib/infra.ts";
import { createLocks, readLock, releaseLock } from "../lib/locks.ts";
import {
  infraOf,
  keyOf,
  Market,
  type PoolPlan,
  type PoolRef,
  type Position,
  poolManagerAdminAbi,
  rangeOf,
  v3AdminAbi,
  v3HelperAbi,
  v4SwapAbi,
} from "../lib/market.ts";
import { quoteOf } from "../lib/quotes.ts";
import { send, sendAll } from "../lib/send.ts";
import { approve, balanceOf, testTokenAbi } from "../lib/test-tokens.ts";
import type { Wallet } from "../lib/wallets.ts";
import { ensure, equal, type Suite } from "./suite.ts";

/** What one side of a pool holds: 0.00001 ETH. The math is exact at any size, and testnet ETH is hard to get. */
const E = 10n ** 13n;
/** A million tokens, worth 0.001 ETH at the pools' price. Small sales fit into a pool, and large ones don't. */
const SUPPLY = 10n ** 24n;
const RANDOM_ACCOUNT = "0x00000000000000000000000000000000c0ffee01";

/** The fees that v3 factories know, and the spacing of the ticks that goes with each. */
const TIERS = [
  { fee: 100, spacing: 1 },
  { fee: 500, spacing: 10 },
  { fee: 3000, spacing: 60 },
  { fee: 10_000, spacing: 200 },
] as const;
const WIDE: readonly Position[] = [
  { from: -6_000, to: 120_000, quote: E },
  { from: 0, to: 3_000, quote: E / 2n },
];
type Placed = Pick<PoolPlan, "fee" | "spacing">;
const [LOWEST, LOW, MIDDLE, HIGH] = TIERS as readonly [Placed, Placed, Placed, Placed];

/**
 * What each case uses: millions of gas, as measured on a private chain, and what its pools take of WETH and of ETH, in E.
 * All of it is rounded up.
 */
export const USED = {
  R1: { gas: 7, weth: 2, eth: 0 },
  R2: { gas: 5, weth: 2, eth: 3 },
  R3: { gas: 14, weth: 6, eth: 0 },
  R4: { gas: 31, weth: 2, eth: 2 },
  R5: { gas: 13, weth: 5, eth: 2 },
  R6: { gas: 8, weth: 3, eth: 2 },
  R7: { gas: 8, weth: 1, eth: 1 },
  R8: { gas: 8, weth: 1, eth: 2 },
  R9: { gas: 4, weth: 0, eth: 5 },
  R10: { gas: 7, weth: 2, eth: 0 },
  R11: { gas: 13, weth: 2, eth: 0 },
  R12: { gas: 24, weth: 2, eth: 8 },
  // It trades until its report is ready, and its wallet is filled again if that takes long.
  R13: { gas: 11, weth: 3, eth: 0 },
  R14: { gas: 15, weth: 2, eth: 0 },
  R15: { gas: 28, weth: 14, eth: 0 },
  R16: { gas: 9, weth: 2, eth: 3 },
  R17: { gas: 7, weth: 2, eth: 2 },
} as const;
type Case = keyof typeof USED;
const MILLION = 1_000_000n;
/** A node only takes a swap from a wallet that has its whole limit left: 5 million at 2.4 times the price (sendAll). */
const ROOM = 12n * MILLION;
/** Testnet ETH is hard to get, and all wallets together have to fit into what the owner is asked for. */
const MOST = 45n * MILLION;

/** What a wallet needs when a case takes it: a fifth more gas than it will use, and the ETH for its pools. */
export function needOf(id: Case, gasPrice: bigint): bigint {
  const { gas, weth, eth } = USED[id];
  const wanted = (BigInt(gas) * MILLION * 12n) / 10n + ROOM;
  // Uniswap rounds up what it takes, by a few wei.
  return (wanted < MOST ? wanted : MOST) * gasPrice + BigInt(weth + eth) * E + 1_000n;
}

/** docs/12 section 2. Every pool is built in Uniswap's own contracts, and every number is compared with them. */
export async function reportsSuite(t: Suite, context: OpsContext): Promise<void> {
  const { client, contracts, wallets, env } = context;
  const { v3Factory, poolManager, stateView } = context.chain.uniswap;
  const infra = infraOf(context);
  const { weth, usdg } = infra;
  const api = new Api(context);
  const clock = await chainClock(context);
  const testInfra = wallets.testInfra as Wallet;
  const steps = infraSteps(env.CONTRACTS_DIR, infra.owner, weth);
  const hook = (name: HookName) => steps.find((step) => step.name === name)?.address as Address;

  // What changes something for everybody comes first. After that, all cases but one run at the same time.
  await topUp(context, testInfra, 3n * MILLION * (await client.getGasPrice()));
  const spacingOf100 = { address: v3Factory, abi: v3AdminAbi, functionName: "feeAmountTickSpacing" } as const;
  if ((await client.readContract({ ...spacingOf100, args: [100] })) === 0) {
    const data = encodeFunctionData({ abi: v3AdminAbi, functionName: "enableFeeAmount", args: [100, 1] });
    await send(client, testInfra, { to: v3Factory, data });
  }
  const controller = { address: poolManager, abi: poolManagerAdminAbi, functionName: "protocolFeeController" } as const;
  if ((await client.readContract(controller)).toLowerCase() !== infra.owner) {
    const args = [infra.owner] as const;
    const data = encodeFunctionData({ abi: poolManagerAdminAbi, functionName: "setProtocolFeeController", args });
    await send(client, testInfra, { to: poolManager, data });
  }

  const idle = [...wallets.tests];
  const queue: ((wallet: Wallet) => void)[] = [];
  let payments: Promise<unknown> = Promise.resolve();
  /** Runs a case with a wallet that no other case uses at the same time. It gets its ETH when the case takes it. */
  const test = async (
    id: Case,
    title: string,
    run: (market: Market, fill: () => Promise<bigint>) => Promise<string>,
  ) => {
    const wallet = idle.pop() ?? (await new Promise<Wallet>((take) => queue.push(take)));
    // The Treasury makes one payment at a time.
    const fill = () => {
      const payment = payments.then(async () => topUp(context, wallet, needOf(id, await client.getGasPrice())));
      payments = payment.catch(() => undefined);
      return payment;
    };
    try {
      await t.test(id, title, async () => {
        await fill();
        const market = new Market(context, wallet);
        market.wrap(BigInt(USED[id].weth) * E + 500n);
        return run(market, fill);
      });
    } finally {
      const next = queue.shift();
      if (next) next(wallet);
      else idle.push(wallet);
    }
  };

  const quote = (pool: PoolRef, amount: bigint, block: bigint) => {
    const { kind, token, quoteToken, fee, zeroForOne } = pool;
    const quotable =
      kind === "v3" ? { kind, tokenIn: token, tokenOut: quoteToken, fee } : { kind, key: keyOf(pool), zeroForOne };
    return quoteOf(client, context.chain.uniswap, quotable, amount, block);
  };

  /** What a swap in the pool itself would take and pay at a block. It runs the real code, but isn't sent. */
  const trySwap = async (market: Market, pool: PoolRef, amount: bigint, block: bigint) => {
    const { to, data = "0x" } = market.swap(pool, amount, { sell: true });
    // Enough to walk through every empty stretch between a dry pool and the end of all prices.
    const call = { account: market.wallet.account.address, to: to as Address, data, gas: 25_000_000n };
    const { data: answer = "0x" } = await client.call({ ...call, blockNumber: block });
    return traded(pool, answer);
  };

  /** Compares everything in a report with Uniswap's quoters at its block. `pools` are the ones for the engine. */
  const verify = async (report: Report, pools: readonly PoolRef[]): Promise<Report> => {
    const block = BigInt(report.blockNumber);
    equal([report.sources, report.chainCheck], [2, pools.length > 0 ? "match" : "quoted"], "sources and chain check");
    equal(
      report.sizes.map((size) => size.bps),
      [...SIZES],
      "sizes",
    );
    const known = report.pools.map(({ id }) => pools.find((pool) => pool.id === id));
    await Promise.all(
      report.sizes.map(async ({ bps, amount, engine, check }) => {
        equal(amount, String((BigInt(report.sellable) * BigInt(bps)) / 10_000n), `amount at ${bps} bps`);
        equal(check, pools.length > 0 ? "match" : null, `check at ${bps} bps`);
        let [sold, out] = [0n, 0n];
        for (const leg of engine.legs) {
          const pool = known[leg.pool];
          ensure(pool !== undefined, `The report uses pool ${leg.pool}, which nobody made`);
          const paid = await quote(pool, BigInt(leg.sold), block);
          equal(leg.out, String(paid), `${pool.kind} pool ${pool.id} for ${leg.sold} at ${bps} bps`);
          sold += BigInt(leg.sold);
          out += BigInt(leg.out);
        }
        equal([engine.sold, engine.out], [String(sold), String(out)], `sums at ${bps} bps`);
      }),
    );
    // What the button "Recompute" does.
    equal(computeReport(await api.file(report.hash, "snapshot")).hash, report.hash, "the recomputed hash");
    return report;
  };
  const verified = async (token: Address, asset: QuoteAsset, pools: readonly PoolRef[]) =>
    verify(await api.report(token, asset), pools);
  /** The price and the tick of a pool in the snapshot of a report. */
  const stateIn = async ({ hash }: Report, { id }: PoolRef) => {
    const pool = parseSnapshot(await api.file(hash, "snapshot")).pools.find((pool) => pool.id === id);
    return { price: pool?.sqrtPrice, tick: pool?.tick };
  };
  const idsOf = (pools: readonly { readonly id: string }[]) => pools.map(({ id }) => id).sort();
  const describe = (report: Report) => {
    const { best, amount, engine } = report.sizes.at(-1) as Report["sizes"][number];
    return `${report.pools.length} pools at block ${report.blockNumber}, ${engine.sold} of ${amount} sold for ${best.out}`;
  };

  await Promise.all([
    test("R1", "one v3 pool gives what QuoterV2 says at all eight sizes", async (market) => {
      const token = market.token({ supply: SUPPLY });
      const pool = market.v3({ token, quoteToken: weth, ...MIDDLE, positions: WIDE });
      await market.build();
      const report = await verified(token, "ETH", [pool]);
      equal(idsOf(report.pools), [pool.id], "pools");
      return describe(report);
    }),

    test("R2", "a v4 pool without a hook, with and without a protocol fee", async (market) => {
      const plain = market.token({ supply: SUPPLY });
      const native = market.token({ supply: SUPPLY });
      const wrapped = market.token({ supply: SUPPLY, side: ["before", weth] });
      const without = market.v4({ token: plain, quoteToken: ETH, ...MIDDLE, positions: WIDE });
      const up = market.v4({ token: native, quoteToken: ETH, ...MIDDLE, positions: WIDE });
      const down = market.v4({ token: wrapped, quoteToken: weth, ...MIDDLE, positions: WIDE });
      await market.build();
      // 0.05% for sales of currency0, and 0.1% for sales of currency1.
      const setFee = (pool: PoolRef) => {
        const args = [keyOf(pool), (1_000 << 12) | 500] as const;
        const data = encodeFunctionData({ abi: poolManagerAdminAbi, functionName: "setProtocolFee", args });
        return { to: poolManager, data, gas: 200_000n };
      };
      await sendAll(client, testInfra, [setFee(up), setFee(down)]);
      const fees: number[] = [];
      for (const pool of [without, up, down]) {
        const report = await verified(pool.token, "ETH", [pool]);
        fees.push(report.pools[0]?.feePips ?? 0);
      }
      // Uniswap takes its fee first, and the pool's fee from the rest: 1000 + 3000 - 3, and 500 + 3000 - 1.5.
      equal(fees, [3_000, 3_997, 3_499], "whole swap fees");
      return `fees of ${fees.join(", ")} millionths`;
    }),

    test("R3", "the token as token0 and as token1, in v3 and v4", async (market) => {
      const seen: string[] = [];
      const made = (["before", "after"] as const).map((side) => {
        const token = market.token({ supply: SUPPLY, side: [side, weth] });
        const plan = { token, quoteToken: weth, positions: WIDE };
        return { side, token, pools: [market.v3({ ...plan, ...MIDDLE }), market.v4({ ...plan, ...LOW })] };
      });
      await market.build();
      for (const { side, token, pools } of made) {
        equal(new Set(pools.map((pool) => pool.zeroForOne)), new Set([side === "before"]), "the side of the token");
        const report = await verified(token, "ETH", pools);
        equal(idsOf(report.pools), idsOf(pools), "pools");
        seen.push(describe(report));
      }
      return seen.join("; ");
    }),

    test("R4", "tight positions with every tick spacing, and empty stretches of the bitmap", async (market) => {
      // Enough to empty every pool, so that every far position is reached.
      const token = market.token({ supply: SUPPLY * 100n });
      const plans = TIERS.map(({ fee, spacing }) => {
        const near = [1, 2, 3, 5, 8].map((n) => ({ from: 0, to: n * spacing, quote: E / 50n }));
        const gap = [{ from: 20 * spacing, to: 21 * spacing, quote: E / 50n }];
        // For a spacing of 1, more than 230 words of the bitmap lie in between.
        const far = [{ from: 60_000, to: 60_000 + 5 * spacing, quote: E / 5n }];
        return { token, fee, spacing, positions: [...near, ...gap, ...far] };
      });
      const pools = plans.flatMap((plan) => [
        market.v3({ ...plan, quoteToken: weth }),
        market.v4({ ...plan, quoteToken: ETH }),
      ]);
      await market.build();
      const report = await verified(token, "ETH", pools);
      equal(idsOf(report.pools), idsOf(pools), "pools");
      const all = report.sizes.at(-1)?.engine.legs ?? [];
      equal(all.length, pools.length, "pools in the largest sale");
      for (const leg of all) ensure(BigInt(leg.out) > (E * 31n) / 100n, `Pool ${leg.pool} paid only ${leg.out}`);
      return describe(report);
    }),

    test(
      "R5",
      "four pools with different prices pay what real swaps pay, and more than any one of them",
      async (market) => {
        const token = market.token({ supply: SUPPLY });
        const plan = { token, positions: WIDE };
        const pools = [
          market.v3({ ...plan, ...MIDDLE, quoteToken: weth }),
          market.v3({ ...plan, ...LOW, quoteToken: weth, dearer: 400 }),
          market.v4({ ...plan, ...MIDDLE, quoteToken: ETH, dearer: -700 }),
          market.v4({ ...plan, ...LOWEST, quoteToken: weth, dearer: 1_500 }),
        ];
        await market.build();
        const report = await verified(token, "ETH", pools);
        const block = BigInt(report.blockNumber);
        let shared = 0;
        for (const { bps, amount, engine } of report.sizes) {
          for (const leg of engine.legs) {
            const pool = pools.find(({ id }) => id === report.pools[leg.pool]?.id) as PoolRef;
            const swapped = await trySwap(market, pool, BigInt(leg.sold), block);
            equal(swapped, { sold: BigInt(leg.sold), out: BigInt(leg.out) }, `a real swap at ${bps} bps in ${pool.id}`);
          }
          if (engine.legs.length > 1) shared++;
          for (const pool of pools) {
            const alone = await trySwap(market, pool, BigInt(amount), block);
            ensure(
              BigInt(engine.out) >= alone.out,
              `At ${bps} bps, ${pool.id} alone pays ${alone.out}, the route ${engine.out}`,
            );
          }
        }
        ensure(shared >= 4, `Only ${shared} sales were shared between pools`);
        return `${shared} of 8 sales are shared. ${describe(report)}`;
      },
    ),

    test("R6", "real swaps along the route pay exactly what the report says", async (market) => {
      const token = market.token({ supply: SUPPLY });
      const plan = { token, positions: WIDE };
      const pools = [
        market.v3({ ...plan, ...MIDDLE, quoteToken: weth }),
        market.v4({ ...plan, ...LOW, quoteToken: ETH, dearer: 200 }),
        market.v4({ ...plan, ...HIGH, quoteToken: weth, dearer: -300 }),
      ];
      await market.build();
      const report = await verified(token, "ETH", pools);
      const { engine } = report.sizes[5] as Report["sizes"][number];
      equal(engine.legs.length, pools.length, "pools in a sale of 25%");
      const me = market.wallet.account.address.toLowerCase() as Address;
      const holdings = async () => {
        const [own, wrapped, plain] = await Promise.all([
          balanceOf(client, token, me),
          balanceOf(client, weth, me),
          client.getBalance({ address: me }),
        ]);
        return { own, eth: wrapped + plain };
      };
      const before = await holdings();
      const receipts = await sendAll(
        client,
        market.wallet,
        engine.legs.map((leg) => {
          const pool = pools.find(({ id }) => id === report.pools[leg.pool]?.id) as PoolRef;
          return market.swap(pool, BigInt(leg.sold), { sell: true });
        }),
      );
      const gas = receipts.reduce((sum, { gasUsed, effectiveGasPrice }) => sum + gasUsed * effectiveGasPrice, 0n);
      const after = await holdings();
      equal(before.own - after.own, BigInt(engine.sold), "tokens that left the wallet");
      equal(after.eth + gas - before.eth, BigInt(engine.out), "ETH and WETH that arrived");
      return `sold ${engine.sold} for ${engine.out} in ${receipts.length} transactions`;
    }),

    test("R7", "a pool that runs dry says what it couldn't take", async (market) => {
      const positions = [{ from: 0, to: 20_000, quote: E }];
      const tokens = [market.token({ supply: SUPPLY * 100n }), market.token({ supply: SUPPLY * 100n })] as const;
      const pools = [
        market.v3({ token: tokens[0], quoteToken: weth, ...MIDDLE, positions }),
        market.v4({ token: tokens[1], quoteToken: ETH, ...MIDDLE, positions }),
      ];
      await market.build();
      const seen: string[] = [];
      for (const pool of pools) {
        const report = await verified(pool.token, "ETH", [pool]);
        const whole = report.sizes.at(-1) as Report["sizes"][number];
        ensure(BigInt(whole.engine.sold) < BigInt(whole.amount), "The pool should have run dry");
        const swapped = await trySwap(market, pool, BigInt(whole.amount), BigInt(report.blockNumber));
        equal(whole.engine.sold, String(swapped.sold), "what the pool took");
        equal(whole.engine.out, String(swapped.out), "what the pool paid");
        seen.push(`${pool.kind}: ${BigInt(whole.amount) - swapped.sold} of ${whole.amount} left`);
      }
      return seen.join(", ");
    }),

    test("R8", "a hook that takes a fee goes the way of the quoter", async (market) => {
      const hooks = hook("feeHook");
      const alone = market.token({ supply: SUPPLY / 100n });
      const both = market.token({ supply: SUPPLY / 100n });
      const positions = [{ from: -6_000, to: 200_000, quote: E }];
      const hooked = market.v4({ token: alone, quoteToken: ETH, ...MIDDLE, positions, hooks });
      const second = market.v4({ token: both, quoteToken: ETH, ...MIDDLE, positions, hooks, dearer: 1_000 });
      const plain = market.v3({ token: both, quoteToken: weth, ...MIDDLE, positions });
      await market.build();
      const seen: string[] = [];
      for (const [pool, others] of [
        [hooked, []],
        [second, [plain]],
      ] as const) {
        const report = await verified(pool.token, "ETH", others);
        equal(idsOf(report.pools), idsOf(others), "pools of the engine");
        equal(
          report.hookedPools.map(({ id, hook }) => [id, hook]),
          [[pool.id, hooks]],
          "hooked pools",
        );
        const block = BigInt(report.blockNumber);
        for (const { bps, amount, quotes, best, engine } of report.sizes) {
          const paid = await quote(pool, BigInt(amount), block);
          equal(quotes, paid === null ? [] : [{ pool: 0, out: String(paid) }], `the quote at ${bps} bps`);
          const wanted =
            paid !== null && paid > BigInt(engine.out) ? "hook" : engine.legs.length > 0 ? "engine" : "none";
          equal(best.source, wanted, `where the best price at ${bps} bps comes from`);
          if (paid !== null) equal((await trySwap(market, pool, BigInt(amount), block)).out, paid, "a real swap");
        }
        const answered = report.sizes.filter(({ quotes }) => quotes.length > 0).length;
        ensure(answered > 0, "The quoter priced no sale at all");
        seen.push(`${answered} of 8 sizes`);
      }
      return `Uniswap priced ${seen.join(", then ")}`;
    }),

    test("R9", "a hook stays in the engine if it has no say in swaps, and only then", async (market) => {
      const [free, watched] = [market.token({ supply: SUPPLY }), market.token({ supply: SUPPLY / 100n })];
      const plan = { quoteToken: ETH, ...MIDDLE, positions: WIDE };
      const hooks = hook("liquidityHook");
      const pool = market.v4({ ...plan, token: free, hooks });
      // This one only counts swaps, but it could also refuse them.
      const counted = market.v4({ ...plan, token: watched, hooks: hook("countingHook") });
      const twin = market.v4({ ...plan, token: watched });
      await market.build();
      const report = await verified(free, "ETH", [pool]);
      equal(report.hookedPools, [], "hooked pools");
      equal(
        report.pools.map(({ id, hook }) => [id, hook]),
        [[pool.id, hooks]],
        "pools of the engine",
      );
      const second = await verified(watched, "ETH", [twin]);
      equal([idsOf(second.pools), idsOf(second.hookedPools)], [[twin.id], [counted.id]], "pools with a twin");
      for (const { bps, amount, quotes } of second.sizes) {
        const paid = await quote(twin, BigInt(amount), BigInt(second.blockNumber));
        equal(quotes, paid === null ? [] : [{ pool: 0, out: String(paid) }], `the same as its twin at ${bps} bps`);
      }
      return describe(report);
    }),

    test("R16", "a hook that lets nobody sell is named, and never counted", async (market) => {
      const [alone, both] = [market.token({ supply: SUPPLY }), market.token({ supply: SUPPLY })];
      const plan = { ...MIDDLE, positions: WIDE };
      // It seems to pay nearly twice as much as the honest pool.
      const closed = [alone, both].map((token) =>
        market.v4({ ...plan, token, quoteToken: ETH, hooks: hook("refusingHook"), dearer: 6_000 }),
      );
      const honest = market.v3({ ...plan, token: both, quoteToken: weth });
      await market.build();
      const report = await verified(both, "ETH", [honest]);
      equal([idsOf(report.pools), report.hookedPools], [[honest.id], []], "pools");
      equal(report.skippedPools, [{ id: closed[1]?.id as Hex, reason: "REFUSED" }], "pools that were left out");
      const { price: sqrtPrice = 0n } = await stateIn(report, honest);
      const face = spotValue({ sqrtPrice, zeroForOne: honest.zeroForOne }, BigInt(report.sellable));
      equal(report.face, String(face), "the face value at the honest pool's price");
      const refusal = await api.report(alone, "ETH").catch((error: unknown) => error);
      ensure(refusal instanceof Refused && refusal.code === "NO_POOLS", `Without another pool: ${refusal}`);
      ensure(refusal.message.includes("has a hook that refused every sale we tried"), refusal.message);
      return `${describe(report)}; alone: ${refusal.message}`;
    }),

    test("R17", "a hook that promises money to Uniswap's quoter and never pays it", async (market) => {
      const token = market.token({ supply: SUPPLY });
      const plan = { token, ...MIDDLE, positions: WIDE };
      const lying = market.v4({ ...plan, quoteToken: ETH, hooks: hook("promisingHook") });
      const honest = market.v3({ ...plan, quoteToken: weth });
      await market.build();
      const report = await verified(token, "ETH", [honest]);
      const [block, amount] = [BigInt(report.blockNumber), BigInt(report.sizes[0]?.amount ?? 0)];
      const [promised, real] = await Promise.all([quote(lying, amount, block), quote(honest, amount, block)]);
      ensure((promised ?? 0n) > 900n * (real ?? 0n) && real !== null, `The quoter said ${promised}, and not ${real}`);
      // Its hook refuses every real sale. Another error would only say something about the node.
      const sale = await trySwap(market, lying, amount, block).catch((error: unknown) => {
        if (isRefusal(error)) return "nothing";
        throw error;
      });
      equal(sale, "nothing", "what a real sale would get");
      equal([idsOf(report.pools), report.hookedPools], [[honest.id], []], "pools");
      equal(report.skippedPools, [{ id: lying.id, reason: "REFUSED" }], "pools that were left out");
      return `the quoter said ${promised} for what gets ${real}`;
    }),

    test("R10", "burned, pooled and locked tokens don't count, and vested ones do", async (market) => {
      const { wallet } = market;
      const token = market.token({ supply: SUPPLY });
      const pools = [
        market.v3({ token, quoteToken: weth, ...MIDDLE, positions: WIDE }),
        market.v4({
          token,
          quoteToken: usdg,
          ...MIDDLE,
          positions: [{ from: -6_000, to: -600, tokens: SUPPLY / 20n }],
        }),
      ];
      market.transfer(token, DEAD, SUPPLY / 10n);
      await market.build();
      const total = SUPPLY / 5n + 1n;
      await approve(client, wallet, token, contracts.locks, total);
      const now = await clock.now();
      const schedule = { start: now - 3_600n, cliff: now - 1_800n, duration: 14_400n };
      const beneficiary = wallet.account.address.toLowerCase() as Address;
      const { ids } = await createLocks(client, wallet, contracts.locks, token, [
        { ...schedule, amount: total, beneficiary, transferable: false },
      ]);
      const { amount: released } = await releaseLock(client, wallet, contracts.locks, ids[0] as bigint);
      ensure(released > 0n && released < total, "The lock should have paid a part");
      const report = await verified(token, "ETH", pools);

      const blockNumber = BigInt(report.blockNumber);
      const at = (account: Address) =>
        client.readContract({
          address: token,
          abi: testTokenAbi,
          functionName: "balanceOf",
          args: [account],
          blockNumber,
        });
      const [burned, inV3, inV4, lock, { timestamp }] = await Promise.all([
        at(DEAD),
        at(pools[0]?.id as Address),
        at(poolManager),
        readLock(client, contracts.locks, ids[0] as bigint),
        client.getBlock({ blockNumber }),
      ]);
      const locked = total - vested(lock.total, lock.start, lock.cliff, lock.duration, timestamp);
      ensure(burned > 0n && inV3 > 0n && inV4 > 0n && locked > 0n, "Every kind should hold some tokens");
      const rows = [
        { address: DEAD, reason: "burn", amount: String(burned) },
        { address: pools[0]?.id, reason: "pool", amount: String(inV3) },
        { address: poolManager, reason: "pool", amount: String(inV4) },
        { address: contracts.locks, reason: "lock", amount: String(locked) },
      ].sort((a, b) => ((a.address as string) < (b.address as string) ? -1 : 1));
      equal(report.excluded as unknown, rows, "what isn't counted");
      equal(report.sellable, String(SUPPLY - burned - inV3 - inV4 - locked), "sellable");
      equal(report.lockedUntil, Number(schedule.start + schedule.duration), "when the last token vests");
      return `${report.sellable} of ${SUPPLY} can be sold`;
    }),

    test("R11", "pools for ETH and for USDG give two reports", async (market) => {
      const token = market.token({ supply: SUPPLY });
      const ether = market.v3({ token, quoteToken: weth, ...MIDDLE, positions: WIDE });
      market.usdg(10n ** 9n);
      const dollars = [
        market.v3({ token, quoteToken: usdg, ...MIDDLE, positions: WIDE.map((p) => ({ ...p, quote: 100_000_000n })) }),
        market.v4({ token, quoteToken: usdg, ...LOW, positions: WIDE.map((p) => ({ ...p, quote: 50_000_000n })) }),
      ];
      await market.build();
      const [inEther, inDollars] = [await verified(token, "ETH", [ether]), await verified(token, "USDG", dollars)];
      equal(idsOf(inEther.pools), [ether.id], "pools of the ETH report");
      equal(idsOf(inDollars.pools), idsOf(dollars), "pools of the USDG report");
      equal(
        [inEther.quote, inDollars.quote].map(({ decimals }) => decimals),
        [18, 6],
        "decimals",
      );
      equal(inEther.sellable, inDollars.sellable, "sellable in both");
      return `${describe(inEther)}; ${describe(inDollars)}`;
    }),

    test("R12", "of eleven pools the eight deepest are used, and the others are named", async (market) => {
      const token = market.token({ supply: SUPPLY });
      // Three pools are much smaller than the others.
      const depths = [80n, 1n, 90n, 2n, 100n, 110n, 120n, 130n, 3n, 140n, 150n].map((percent) => (E * percent) / 100n);
      const pools = depths.map((quote, i) => {
        const plan = { token, positions: [{ from: -600, to: 60_000, quote }] };
        const tier = TIERS[i];
        if (tier) return market.v3({ ...plan, ...tier, quoteToken: weth });
        return market.v4({ ...plan, fee: 1_000 + i, spacing: 60, quoteToken: ETH });
      });
      await market.build();
      const report = await verified(token, "ETH", pools);
      const small = pools.filter((_, i) => (depths[i] as bigint) < E / 10n);
      equal(idsOf(report.skippedPools), idsOf(small), "pools that were left out");
      equal(new Set(report.skippedPools.map(({ reason }) => reason)), new Set(["BEYOND_LIMIT"]), "why");
      equal(idsOf(report.pools), idsOf(pools.filter((pool) => !small.includes(pool))), "pools that were used");
      return describe(report);
    }),

    test(
      "R14",
      "what isn't a token, has odd decimals, no pool or nothing to sell gets the right answer",
      async (market) => {
        const { wallet } = market;
        const odd = market.token({ supply: SUPPLY, decimals: 40 });
        const lonely = market.token({ supply: SUPPLY });
        const stuck = market.token({ supply: SUPPLY });
        market.v3({ token: stuck, quoteToken: weth, ...MIDDLE, positions: WIDE });
        // All of these are for sale from the pool's price on, and nobody has bought any yet.
        const launched = market.token({ supply: SUPPLY, side: ["before", weth] });
        const launch = { token: launched, quoteToken: weth, positions: [{ from: -6_000, to: 0, tokens: SUPPLY / 2n }] };
        const launches = [market.v3({ ...launch, ...LOW }), market.v4({ ...launch, ...LOW })];
        await market.build();
        for (const pool of launches) {
          const { sold, out } = await trySwap(market, pool, SUPPLY / 100n, await client.getBlockNumber());
          equal([sold, out], [0n, 0n], `a sale to the new pool ${pool.id}`);
        }
        const left = await balanceOf(client, stuck, wallet.account.address);
        await approve(client, wallet, stuck, contracts.locks, left);
        const now = await clock.now();
        const beneficiary = wallet.account.address.toLowerCase() as Address;
        const waiting = { start: now, cliff: now + 86_400n, duration: 86_400n, transferable: false };
        await createLocks(client, wallet, contracts.locks, stuck, [{ ...waiting, amount: left, beneficiary }]);
        const refusal = async (token: string) => {
          const error = await api.report(token as Address, "ETH").catch((error: unknown) => error);
          if (!(error instanceof Refused))
            throw new Error(`${token} got ${error instanceof Error ? error : "a report"}`);
          return error.code;
        };
        const answers = {
          nothing: await refusal(RANDOM_ACCOUNT),
          contract: await refusal(poolManager),
          odd: await refusal(odd),
          lonely: await refusal(lonely),
          stuck: await refusal(stuck),
          launched: await refusal(launched),
          nonsense: await refusal("0x1234"),
          weth: await refusal(weth),
        };
        equal(
          answers as Record<string, string>,
          {
            nothing: "TOKEN_NOT_FOUND",
            contract: "NOT_ERC20",
            odd: "BAD_DECIMALS",
            lonely: "NO_POOLS",
            stuck: "NOTHING_SELLABLE",
            launched: "NO_POOLS",
            nonsense: "BAD_REQUEST",
            weth: "NO_POOLS",
          },
          "answers",
        );
        return Object.values(answers).join(", ");
      },
    ),

    test("R15", "pools whose last swap ended exactly on an active tick", async (market) => {
      const ahead = { from: 600, to: 1_200, quote: E / 4n };
      const behind = { from: -1_200, to: -600, tokens: SUPPLY / 100n };
      const seen: string[] = [];
      const made = (["before", "after"] as const).map((side) => {
        const token = market.token({ supply: SUPPLY, side: [side, weth] });
        const plan = { token, quoteToken: weth, positions: [{ from: -6_000, to: 60_000, quote: E }, ahead, behind] };
        const pools = [
          { pool: market.v3({ ...plan, ...MIDDLE }), sell: true },
          { pool: market.v3({ ...plan, ...LOW }), sell: false },
          { pool: market.v4({ ...plan, ...MIDDLE }), sell: true },
          { pool: market.v4({ ...plan, ...LOW }), sell: false },
        ];
        return { token, pools };
      });
      await market.build();
      const ends = new Map<Hex, { tick: number; price: bigint }>();
      for (const { pools } of made) {
        for (const { pool, sell } of pools) {
          const { lower, upper } = rangeOf(pool, sell ? ahead : behind);
          // The end of the range that a swap in this direction meets first.
          const tick = sell === pool.zeroForOne ? upper : lower;
          ends.set(pool.id, { tick, price: sqrtPriceAtTick(tick) });
          market.plan(market.swap(pool, sell ? SUPPLY / 10n : E, { sell, limit: sqrtPriceAtTick(tick) }));
        }
      }
      await market.build();
      for (const { token, pools } of made) {
        const report = await verified(
          token,
          "ETH",
          pools.map(({ pool }) => pool),
        );
        equal(report.pools.length, pools.length, "pools");
        for (const { pool, sell } of pools) {
          const end = ends.get(pool.id) as { tick: number; price: bigint };
          // Uniswap has crossed the tick if the price came from above, and then counts itself to the range below.
          const tick = sell === pool.zeroForOne ? end.tick - 1 : end.tick;
          equal(await stateIn(report, pool), { price: end.price, tick }, `where ${pool.id} is`);
        }
        seen.push(describe(report));
      }
      return seen.join("; ");
    }),
  ]);

  // This one slows down the second source for everybody, so that the report takes a few blocks.
  await test("R13", "a pool that changes while its report is made", async (market, fill) => {
    const token = market.token({ supply: SUPPLY });
    const plan = { token, quoteToken: weth, positions: WIDE };
    const pools = [market.v3({ ...plan, ...MIDDLE }), market.v4({ ...plan, ...LOW })];
    await market.build();
    let done = false;
    const { address } = market.wallet.account;
    // A round uses one million gas.
    const low = (ROOM + 2n * MILLION) * (await client.getGasPrice());
    const trade = async () => {
      while (!done) {
        if ((await client.getBalance({ address })) < low) await fill();
        const swaps = pools.map((pool) => market.swap(pool, SUPPLY / 20_000n, { sell: true }));
        await sendAll(client, market.wallet, [...swaps, ...swaps, ...swaps, ...swaps]);
      }
    };
    const ask = async () => {
      const report = await api.report(token, "ETH");
      return { report, end: await client.getBlockNumber() };
    };
    const both = () => Promise.all([ask().finally(() => (done = true)), trade()]);
    const slow = { b: { delayMs: 400 } };
    const [{ report, end }] = env.APP_ENV === "rehearsal" ? await withFaults(context, slow, both) : await both();
    const priceAt = async ({ kind, id }: PoolRef, blockNumber: bigint) => {
      if (kind === "v3") {
        return (await client.readContract({ address: id, abi: v3PoolAbi, functionName: "slot0", blockNumber }))[0];
      }
      const getSlot0 = { address: stateView, abi: stateViewAbi, functionName: "getSlot0", args: [id] } as const;
      return (await client.readContract({ ...getSlot0, blockNumber }))[0];
    };
    const block = BigInt(report.blockNumber);
    for (const pool of pools) {
      const price = await priceAt(pool, block);
      equal((await stateIn(report, pool)).price, price, `the price of ${pool.id} at block ${block}`);
      ensure(price !== (await priceAt(pool, end)), `Pool ${pool.id} didn't change until the report was ready`);
    }
    await verify(report, pools);
    return `every number is from block ${block}, and the report was ready at block ${end}`;
  });
}

/** What a swap took and paid, from the answer of the router that made it. */
function traded(pool: PoolRef, answer: Hex): { sold: bigint; out: bigint } {
  const paid = (): readonly [bigint, bigint] => {
    if (pool.kind === "v3") return decodeFunctionResult({ abi: v3HelperAbi, functionName: "swap", data: answer });
    // v4 packs both amounts into one word, and counts what the swapper gets.
    const delta = decodeFunctionResult({ abi: v4SwapAbi, data: answer });
    return [-(delta >> 128n), -BigInt.asIntN(128, delta)];
  };
  const [amount0, amount1] = paid();
  return pool.zeroForOne ? { sold: amount0, out: -amount1 } : { sold: amount1, out: -amount0 };
}
