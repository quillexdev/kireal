import type { Report } from "@kireal/api/schemas";
import {
  ask,
  BlockReader,
  type BlockRef,
  DEAD,
  ETH,
  erc20Abi,
  findV3Pools,
  hookChangesSwaps,
  isNodeTrouble,
  readBlock,
  trySales,
} from "@kireal/chain";
import { locks } from "@kireal/db";
import { type Address, KirealError, vested } from "@kireal/engine";
import { locksAbi } from "@kireal/engine/abi";
import { eq } from "drizzle-orm";
import type { OpsContext } from "../context.ts";
import type { Refused } from "../lib/api.ts";
import type { LiveToken } from "../lib/live-tokens.ts";
import { type QuotablePool, quoteOf } from "../lib/quotes.ts";

/** How much of what the engine sold Uniswap's quoters have to confirm, in percent. */
export const LEAST_CONFIRMED = 95;

export interface Confirmed {
  /** The parts of all sales, one for each pool that a sale used. */
  readonly parts: number;
  /** Those of which a quoter named the same amount. */
  readonly matched: number;
  /** Reports about pools that the engine computes, in which no quoter has confirmed anything. */
  readonly unproved: number;
}
type Checked = Pick<Report, "pools"> & {
  readonly sizes: readonly {
    readonly engine: { readonly legs: readonly { readonly check: string }[] };
    readonly check: string | null;
  }[];
};

export function confirmedParts(reports: readonly Checked[]): Confirmed {
  const parts = reports.flatMap(({ sizes }) => sizes.flatMap(({ engine }) => engine.legs));
  // Where no pool pays anything there are no parts, and the quoter can confirm just that.
  const isProved = ({ sizes }: Checked) =>
    sizes.some(({ check, engine }) => check === "match" || engine.legs.some((leg) => leg.check === "match"));
  return {
    parts: parts.length,
    matched: parts.filter(({ check }) => check === "match").length,
    unproved: reports.filter((report) => report.pools.length > 0 && !isProved(report)).length,
  };
}

/** What the chain says about the reason why a token has no report. It never names the token. */
export type Verdict = { readonly is: "right" } | { readonly is: "wrong" | "unchecked"; readonly why: string };
const RIGHT: Verdict = { is: "right" };
/** These reasons say something about the chain. Every other one is a problem of Kireal or its nodes. */
export const CHECKABLE: readonly string[] = ["NO_POOLS", "NOTHING_SELLABLE"];

/** The smallest sale in a report is a thousandth of what can be sold. */
const SMALLEST = 1_000n;
/** Even smaller ones, for pools in which a report takes any buyer at all. */
const SMALLER = [SMALLEST, 10n ** 6n, 10n ** 9n];
const TOKEN_GAS = 5_000_000n;
const LOCK_GAS = 20_000;

/** Looks for itself whether there really is nothing to sell, or nobody who buys. */
export async function judge(context: OpsContext, live: LiveToken, { code, message }: Refused): Promise<Verdict> {
  if (!CHECKABLE.includes(code)) return { is: "wrong", why: message };
  const { client } = context;
  try {
    const block = await readBlock(client, "latest");
    const reader = new BlockReader(client, block.number);
    const sellable = await sellableAt(context, reader, block, live.token);
    if (sellable === null) return { is: "wrong", why: `${code}, but the token doesn't say who has how much` };
    if (code === "NOTHING_SELLABLE") {
      return sellable === 0n ? RIGHT : { is: "wrong", why: `${code}, but somebody can sell` };
    }
    const buyer = sellable > 0n && (await findBuyer(context, reader, live.pool, sellable));
    return buyer ? { is: "wrong", why: `${code}, but ${buyer}` } : RIGHT;
  } catch (error) {
    // A node that refuses what every node can answer is no better than one that is away.
    const isRefused = error instanceof KirealError && error.code === "UPSTREAM_UNAVAILABLE";
    if (!isRefused && !isNodeTrouble(error)) throw error;
    return { is: "unchecked", why: "the node didn't answer" };
  }
}

/** Who would buy in this pool, or null if nobody does. */
async function findBuyer(
  { chain: { uniswap }, client }: OpsContext,
  reader: BlockReader,
  pool: QuotablePool,
  sellable: bigint,
): Promise<string | null> {
  const isHooked = pool.kind === "v4" && hookChangesSwaps(pool.key.hooks);
  const amounts = (isHooked ? [SMALLEST] : SMALLER).map((part) => sellable / part).filter((amount) => amount > 0n);
  for (const amount of amounts) {
    const out = await quoteOf(client, uniswap, pool, amount, reader.block);
    if (out === null || out === 0n) continue;
    if (!isHooked) return "the quoter would buy some";
    // A hook can promise more than it pays. Kireal only believes the quoter if a trial sale gets the money.
    const [[paid] = []] = await trySales(reader, uniswap, [[{ pool: pool.key, zeroForOne: pool.zeroForOne, amount }]]);
    if (typeof paid === "bigint" && paid > 0n) return "a trial sale got its money";
  }
  return null;
}

/**
 * What isn't burned, in a pool, or held back by Kireal's locks, at one block. Null if the token doesn't answer. The
 * reporter counts the same with other code (readExcluded), so one mistake can't be in both.
 */
async function sellableAt(
  { chain: { uniswap }, contracts, database: { db } }: OpsContext,
  reader: BlockReader,
  { timestamp }: BlockRef,
  token: Address,
): Promise<bigint | null> {
  const [pools, own] = await Promise.all([
    findV3Pools(reader, uniswap, token),
    db.select({ id: locks.id }).from(locks).where(eq(locks.token, token)),
  ]);
  const holders = [DEAD, uniswap.poolManager, ...pools.map(({ address }) => address), contracts.locks];
  const balanceOf = (holder: Address) => ask(token, erc20Abi, "balanceOf", [holder]);
  const [answers, [supply], [burned], terms] = await Promise.all([
    reader.settle(holders.map(balanceOf), TOKEN_GAS),
    reader.settle([ask(token, erc20Abi, "totalSupply", [])], TOKEN_GAS),
    reader.settle([balanceOf(ETH)], TOKEN_GAS),
    reader.all(own.map(({ id }) => ask(contracts.locks, locksAbi, "getLock", [id], LOCK_GAS))),
  ]);
  const balances = answers.flatMap((answer) => (answer.ok ? [answer.value] : []));
  if (balances.length < holders.length || !supply?.ok) return null;
  const inLocks = balances.pop() ?? 0n;
  let [unvested, due] = [0n, 0n];
  for (const { total, released, start, cliff, duration } of terms) {
    const free = vested(total, start, cliff, duration, timestamp);
    unvested += total - free;
    due += free - released;
  }
  // What is due can be released and sold at once. If a token took some of the balance away, less is held back.
  const heldBack = [unvested, inLocks > due ? inLocks - due : 0n].reduce((a, b) => (a < b ? a : b));
  // Some tokens refuse to talk about the zero address, and then nobody can send them there either.
  const zero = burned?.ok ? burned.value : 0n;
  return supply.value - balances.reduce((sum, balance) => sum + balance, zero + heldBack);
}
