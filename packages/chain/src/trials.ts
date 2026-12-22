import { type Hex, KirealError } from "@kireal/engine";
import { decodeAbiParameters, encodeDeployData, parseAbiParameters } from "viem";
import { trialSalesAbi } from "./abis.ts";
import type { UniswapContracts } from "./config.ts";
import type { BlockReader } from "./multicall.ts";
import type { V4PoolKey } from "./pools-v4.ts";
import { TRIAL_SALES } from "./trial-code.ts";

/** A sale of exactly this amount. */
export interface TrialSale {
  readonly pool: V4PoolKey;
  readonly zeroForOne: boolean;
  readonly amount: bigint;
}
/** What arrives, or why nothing does: the pool can't take all of it, somebody refuses, or nobody has tried it. */
export type Trial = bigint | "dry" | "refused" | "untried";

/** PoolManager counts the amounts of a swap in int128. */
export const MAX_V4_AMOUNT = (1n << 127n) - 1n;
/**
 * What one sale may use, and its quote as well. A pool that needs more counts as refusing. That was one of 645 sales that
 * paid in a sample of 1,390 pools on Robinhood Chain.
 */
const SALE_GAS = 5_000_000n;
/** So many sales share a request, because most of them fail early. A node takes up to 194 of them. */
const SALES_PER_REQUEST = 150;

// How the word about a sale begins (contracts/lens/TrialSales.sol).
const RESULTS = ["untried", "paid", "dry", "refused", "ran out"] as const;
const AMOUNT = (1n << 248n) - 1n;

/**
 * Sells in v4 pools and takes everything back, to see what arrives. A sale only counts if Uniswap's quoter names the
 * same amount. Each list has the sales in one pool, with the smallest first. If `most` requests aren't enough, the
 * last sales aren't tried.
 */
export async function trySales(
  reader: BlockReader,
  contracts: Pick<UniswapContracts, "poolManager" | "v4Quoter">,
  pools: readonly (readonly TrialSale[])[],
  most = Number.POSITIVE_INFINITY,
): Promise<Trial[][]> {
  const sales = pools.flat();
  const words = sales.map(() => 0n);
  let left = [...sales.keys()];
  let together = SALES_PER_REQUEST;
  for (let requests = 0; left.length > 0 && requests < most; ) {
    const groups = Array.from({ length: Math.ceil(left.length / together) }, (_, i) =>
      left.slice(i * together, (i + 1) * together),
    ).slice(0, most - requests);
    requests += groups.length;
    const answers = await Promise.all(
      groups.map((group) =>
        request(
          reader,
          contracts,
          group.map((place) => sales[place] as TrialSale),
        ),
      ),
    );
    for (const [i, group] of groups.entries()) {
      for (const [n, word] of (answers[i] as readonly bigint[]).entries()) words[group[n] as number] = word;
    }
    left = left.filter((place) => words[place] === 0n);
    // If the gas wasn't enough for so many sales, the next requests have as many as it was enough for.
    const tried = answers.reduce((sum, answer) => sum + answer.filter((word) => word !== 0n).length, 0);
    together = Math.ceil(tried / groups.length);
  }
  let next = 0;
  return pools.map((own) => {
    const results = own.map((): Trial | "ran out" => {
      const word = words[next++] as bigint;
      const result = RESULTS[Number(word >> 248n)];
      if (result === undefined || (result === "untried" && word !== 0n))
        throw new Error(`Nobody knows the answer ${word}`);
      return result === "paid" ? word & AMOUNT : result;
    });
    // Larger sales aren't tried once one has run out of gas. They may be in another request, which doesn't know that.
    const end = results.indexOf("ran out");
    return results.map((result, i) => (result === "ran out" || (end >= 0 && i > end) ? "refused" : result));
  });
}

/** One word about each sale. At least the first one was tried. */
async function request(
  reader: BlockReader,
  { poolManager, v4Quoter }: Pick<UniswapContracts, "poolManager" | "v4Quoter">,
  sales: readonly TrialSale[],
): Promise<readonly bigint[]> {
  const args = [poolManager, v4Quoter, SALE_GAS, sales] as const;
  const answer = await reader.run(encodeDeployData({ abi: trialSalesAbi, bytecode: TRIAL_SALES, args }));
  const words = answer === null ? [] : wordsIn(answer);
  if (words.length === sales.length && words[0] !== 0n) return words;
  throw new KirealError("UPSTREAM_UNAVAILABLE", { block: String(reader.block), failed: "trial sales" });
}

function wordsIn(answer: Hex): readonly bigint[] {
  try {
    return decodeAbiParameters(parseAbiParameters("uint256[]"), answer)[0];
  } catch {
    return [];
  }
}
