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
    ...(locks ? [{ address: locks.contract, reason: "lock" as const }] : []),
  ];
  const [balances, owed] = await Promise.all([
    readBalances(
      reader,
      token,
      places.map(({ address }) => address),
    ),
    locks ? readOwed(reader, token, timestamp, locks) : NOTHING,
  ]);
  const rows = places
    .map((place, i): ExcludedRow => {
      const balance = balances[i] as bigint;
      return { ...place, amount: place.reason === "lock" ? stillLocked(owed, balance) : balance };
    })
    .filter(({ amount }) => amount > 0n);
  return { rows, lockedUntil: rows.some(({ reason }) => reason === "lock") ? owed.until : null };
}

/** What KirealLocks still owes of a token, by its own books. */
interface Owed {
  /** The part that hasn't vested yet. */
  readonly unvested: bigint;
  /** The part that has vested, and that nobody has released yet. */
  readonly due: bigint;
  /** When the last of it vests. Null if everything has. */
  readonly until: bigint | null;
}
const NOTHING: Owed = { unvested: 0n, due: 0n, until: null };

/**
 * How much of the unvested part is really there. Some tokens can take balances away, and then the contract has less than
 * it owes. Whatever is due can be released and sold at any moment, so only what is left after that counts as locked.
 */
function stillLocked({ unvested, due }: Owed, balance: bigint): bigint {
  const left = balance > due ? balance - due : 0n;
  return left < unvested ? left : unvested;
}

async function readOwed(
  reader: BlockReader,
  token: Address,
  timestamp: bigint,
  { contract, ids, next }: KnownLocks,
): Promise<Owed> {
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
  let unvested = 0n;
  let until: bigint | null = null;
  for (const { total, start, cliff, duration } of own) {
    const left = total - vested(total, start, cliff, duration, timestamp);
    if (left === 0n) continue;
    unvested += left;
    const end = start + duration;
    if (until === null || end > until) until = end;
  }
  return { unvested, due: held - unvested, until };
}
