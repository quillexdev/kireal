import type { Address, Hex } from "@kireal/engine";
import type { PublicClient } from "viem";
import type { OpsContext } from "../context.ts";

/** The first three transactions of the Treasury, in this order (docs/11 section 6). */
const CONTRACTS = [
  ["KirealMath", "math"],
  ["KirealLocks", "locks"],
  ["KirealReports", "reports"],
] as const;

/** One entry in deployments/<chainId>.json. What no node could say is null. */
export interface Deployment {
  readonly name: (typeof CONTRACTS)[number][0];
  readonly address: Address;
  readonly tx: Hex | null;
  readonly block: number | null;
}
/** What a step writes down about them. It happens only once, so whatever is known already stays. */
export interface Deployed {
  readonly contracts?: readonly Deployment[];
  /** The one that the launch page links to: the last of the three. */
  readonly tx?: Hex | null;
  /** Who has sent them. With another Treasury, nothing of this is true any more. */
  readonly treasury?: Address;
}
export const DEPLOYED = ["contracts", "tx", "treasury"] as const satisfies readonly (keyof Deployed)[];

/**
 * Finds the transactions that created the three contracts, and their blocks. The chain itself knows them, so it doesn't
 * matter which container has sent them. If it can't be asked, the step goes on: the contracts are there, and only the
 * file about them has a gap.
 */
export async function deployments(context: OpsContext, { contracts: known = [], tx }: Deployed): Promise<Deployed> {
  const { client, contracts, life, log, wallets } = context;
  let newest: bigint | null = null;
  const creationOf = async (address: Address, nonce: number): Promise<Creation | null> => {
    const before = known.find((entry) => entry.address === address);
    if (before?.tx && before.block !== null) return { tx: before.tx, block: before.block };
    try {
      const treasury = wallets.treasury.account.address;
      return await transactionWith(client, treasury, nonce, newest ?? (await client.getBlockNumber()));
    } catch (err) {
      life.signal.throwIfAborted();
      log.warn({ err, address }, "couldn't find the transaction that created a contract");
      return null;
    }
  };
  const found: Deployment[] = [];
  // None of them is in a later block than the next one, so the search begins with the last one.
  for (const [nonce, [name, key]] of [...CONTRACTS.entries()].reverse()) {
    const address = contracts[key];
    const creation = await creationOf(address, nonce);
    if (creation) newest = BigInt(creation.block);
    found.unshift({ name, address, tx: creation?.tx ?? null, block: creation?.block ?? null });
  }
  return { contracts: found, tx: found.at(-1)?.tx ?? tx ?? null };
}

interface Creation {
  readonly tx: Hex;
  readonly block: number;
}
/** The transaction of an account with this nonce, which is in a block up to `newest`. */
async function transactionWith(
  client: PublicClient,
  account: Address,
  nonce: number,
  newest: bigint,
): Promise<Creation> {
  const isSentBy = async (blockNumber: bigint) =>
    (await client.getTransactionCount({ address: account, blockNumber })) > nonce;
  // It isn't in `low` or before, and it is in `high` or before. Most likely it was sent a moment ago, and many nodes
  // only remember the last minutes, so the search goes back slowly at first.
  let [low, high] = [-1n, newest];
  for (let back = 64n; newest - back > low; back *= 2n) {
    if (await isSentBy(newest - back)) high = newest - back;
    else low = newest - back;
  }
  while (high - low > 1n) {
    const middle = (low + high) / 2n;
    if (await isSentBy(middle)) high = middle;
    else low = middle;
  }
  const { transactions } = await client.getBlock({ blockNumber: high, includeTransactions: true });
  const lower = account.toLowerCase();
  const sent = transactions.find((other) => other.from.toLowerCase() === lower && other.nonce === nonce);
  if (!sent) throw new Error(`Block ${high} doesn't have transaction ${nonce} of ${account}`);
  return { tx: sent.hash, block: Number(high) };
}
