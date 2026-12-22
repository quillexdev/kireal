import { type Address, type ExcludedRow, KirealError, vested } from "@kireal/engine";
import { locksAbi } from "@kireal/engine/abi";
import { DEAD, ETH } from "./config.ts";
import { ask, type BlockReader } from "./multicall.ts";
import { readBalances } from "./token.ts";

/** What the index knows about a token's locks. */
export interface KnownLocks {
  readonly contract: Address;
  /** The IDs of this token's locks. */
  readonly ids: readonly bigint[];
  /** The first lock ID that the index hasn't seen. Later ones are looked up in the contract. */
  readonly next: bigint;
}
const LOCK_GAS = 20_000;

export interface Excluded {
  readonly rows: ExcludedRow[];
  /** When the last locked token vests. Null if Kireal's locks hold none that hasn't. */
  readonly lockedUntil: bigint | null;
}

/** The part of the supply that nobody can sell: burned, in a pool, or locked (the rows `x` of docs/04 section 2). */
export async function readExcluded(
  reader: BlockReader,
  request: {
    readonly token: Address;
    /** The time of the block. Vesting never uses this computer's clock. */
    readonly timestamp: bigint;
    readonly pools: readonly Address[];
    readonly locks: KnownLocks | null;
  },
): Promise<Excluded> {
  const { token, timestamp, pools, locks } = request;
  const places = [
    ...[ETH, DEAD].map((address) => ({ address, reason: "burn" as const })),
    ...pools.map((address) => ({ address, reason: "pool" as const })),
  ];
  const [balances, locked] = await Promise.all([
    readBalances(
      reader,
      token,
      places.map(({ address }) => address),
    ),
    locks ? stillLocked(reader, token, timestamp, locks) : NOTHING,
  ]);
  const rows: ExcludedRow[] = places.map((place, i) => ({ ...place, amount: balances[i] as bigint }));
  if (locks) rows.push({ address: locks.contract, reason: "lock", amount: locked.amount });
  return { rows: rows.filter(({ amount }) => amount > 0n), lockedUntil: locked.until };
}

const NOTHING: { readonly amount: bigint; readonly until: bigint | null } = { amount: 0n, until: null };

/** The sum of what hasn't vested yet. Tokens that have vested can be sold, whether or not they were released. */
async function stillLocked(
  reader: BlockReader,
  token: Address,
  timestamp: bigint,
  { contract, ids, next }: KnownLocks,
): Promise<typeof NOTHING> {
  const [[count = 0n], [held = 0n]] = await Promise.all([
    reader.all([ask(contract, locksAbi, "lockCount", [])]),
    reader.all([ask(contract, locksAbi, "lockedOf", [token])]),
  ]);
  if (held === 0n) return NOTHING;
  const wanted = ids.filter((id) => id < next && id <= count);
  for (let id = next; id <= count; id++) wanted.push(id);
  const all = await reader.all(wanted.map((id) => ask(contract, locksAbi, "getLock", [id], LOCK_GAS)));
  const own = all.filter((lock) => lock.token.toLowerCase() === token);
  // The contract keeps this sum itself, so a lock that the index missed can't go unnoticed.
  const found = own.reduce((sum, lock) => sum + lock.total - lock.released, 0n);
  if (found !== held)
    throw new KirealError("INTERNAL", { token, lockedHere: String(found), lockedThere: String(held) });
  return own.reduce((sum, { total, start, cliff, duration }) => {
    const left = total - vested(total, start, cliff, duration, timestamp);
    if (left === 0n) return sum;
    const end = start + duration;
    return { amount: sum.amount + left, until: sum.until !== null && sum.until > end ? sum.until : end };
  }, NOTHING);
}
