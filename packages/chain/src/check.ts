import { type PoolState, type ReportData, type Snapshot, sell } from "@kireal/engine";
import type { PublicClient } from "viem";
import { isNodeTrouble } from "./clients.ts";
import { ETH, type UniswapContracts } from "./config.ts";
import { type Answer, BlockReader, type Call, type RequestBudget } from "./multicall.ts";
import type { V4Pool } from "./pools-v4.ts";
import { askV3Quoter, askV4Quoter, refusalReason } from "./quoter.ts";
import { MAX_V4_AMOUNT } from "./trials.ts";

export interface CheckedLeg {
  readonly bps: number;
  /** The pool's place in the snapshot. */
  readonly pool: number;
  readonly result: "match" | "differs" | "unavailable";
  /** What Uniswap's quoter answered, or null if it gave no number. */
  readonly quoted: bigint | null;
  /** Why it gave no number. */
  readonly reason: string | null;
}
export interface CheckResult {
  /** `quoted` means that the engine computed nothing, because every pool has a hook and Uniswap's own quotes. */
  readonly status: "match" | "differs" | "partial" | "quoted" | "unavailable";
  readonly legs: readonly CheckedLeg[];
}

/**
 * Asks Uniswap's own quoters, at the block of the snapshot, what every part of every sale pays. They get the amount
 * that was sold, not the one that was asked for: the v4 quoter refuses what a pool can't absorb. If the engine found
 * that no pool pays anything for a sale, they have to say the same about each pool.
 */
export async function checkAgainstQuoter(
  c: PublicClient,
  snapshot: Snapshot,
  data: ReportData,
  options: {
    readonly contracts: UniswapContracts;
    /** The v4 pools in the snapshot, which only has their IDs. */
    readonly v4Pools: readonly V4Pool[];
    readonly budget?: RequestBudget;
  },
): Promise<CheckResult> {
  const sales = data.sizes.flatMap(({ bps, amount, legs }) =>
    (legs.length > 0 ? legs : unpaid(snapshot.pools, amount)).map((leg) => ({ bps, ...leg })),
  );
  // A pool that runs dry sells the same amount at several sizes. One answer is enough for all of them.
  const questions = new Map<string, Call<bigint>>();
  for (const { pool: index, sold } of sales) {
    const pool = snapshot.pools[index];
    if (!pool) throw new Error(`The report names pool ${index}, which isn't in its snapshot`);
    const key = `${index}:${sold}`;
    if (questions.has(key) || (pool.kind === "v4" && sold > MAX_V4_AMOUNT)) continue;
    questions.set(key, question(snapshot, pool, sold, options));
  }
  if (sales.length === 0) return { status: "quoted", legs: [] };
  const reader = new BlockReader(c, snapshot.block, options.budget);
  const answers = await reader.limited(options.contracts.multicall, [...questions.values()]).catch((error) => {
    // A report is complete without its check, so trouble with the node only means that there is no answer.
    if (isNodeTrouble(error)) return null;
    throw error;
  });
  const answered = new Map([...questions.keys()].map((key, i) => [key, answers?.[i]]));

  const legs = sales.map(({ bps, pool, sold, out }): CheckedLeg => {
    const key = `${pool}:${sold}`;
    return { bps, pool, ...compare(answered.get(key), out, questions.has(key)) };
  });
  const count = (result: CheckedLeg["result"]) => legs.filter((leg) => leg.result === result).length;
  if (count("differs") > 0) return { status: "differs", legs };
  if (count("match") === legs.length) return { status: "match", legs };
  return { status: count("match") > 0 ? "partial" : "unavailable", legs };
}

/** What each of these pools takes of this amount without paying for it. */
const unpaid = (pools: readonly PoolState[], amount: bigint) =>
  pools.flatMap((state, pool) => {
    const { used, out } = sell(state, amount);
    if (out > 0n) throw new Error(`The report has no sale of ${amount}, but pool ${pool} pays for it`);
    return used > 0n ? [{ pool, sold: used, out }] : [];
  });

function compare(
  answer: Answer<bigint> | undefined,
  out: bigint,
  asked: boolean,
): Pick<CheckedLeg, "result" | "quoted" | "reason"> {
  if (!asked) return { result: "unavailable", quoted: null, reason: "too large for the quoter" };
  if (!answer) return { result: "unavailable", quoted: null, reason: "no answer from the node" };
  if (answer.ok) return { result: answer.value === out ? "match" : "differs", quoted: answer.value, reason: null };
  if (answer.ranOut) return { result: "unavailable", quoted: null, reason: "more gas than a call may use" };
  // If Uniswap refuses a sale that the engine priced, one of the two is wrong.
  return { result: "differs", quoted: null, reason: refusalReason(answer.reason) };
}

function question(
  { token, quote }: Snapshot,
  pool: PoolState,
  amount: bigint,
  { contracts, v4Pools }: { readonly contracts: UniswapContracts; readonly v4Pools: readonly V4Pool[] },
): Call<bigint> {
  const gas = estimate(pool, amount);
  if (pool.kind === "v3") {
    const quoteToken = quote.address === ETH ? contracts.weth : quote.address;
    return askV3Quoter(contracts, { token: token.address, quoteToken, fee: Number(pool.fee), amount }, gas);
  }
  const key = v4Pools.find(({ id }) => id === pool.id);
  if (!key) throw new Error(`Nobody gave the key of pool ${pool.id}`);
  return askV4Quoter(contracts, { pool: key, zeroForOne: pool.zeroForOne, amount }, gas);
}

/** Roughly what the quoter needs for this sale. Most of it goes into the ticks that the price crosses. */
function estimate(pool: PoolState, amount: bigint): number {
  const { tick } = sell(pool, amount).state;
  const crossed = pool.ticks.filter((row) => (pool.zeroForOne ? row.tick > tick : row.tick <= tick)).length;
  const words = Math.abs(tick - pool.tick) / pool.spacing / 256;
  return Math.ceil(200_000 + crossed * 35_000 + words * 5_000);
}
