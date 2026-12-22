import { isNodeTrouble, readTokenSafely } from "@kireal/chain";
import { type Database, locks, tokens } from "@kireal/db";
import { KirealError } from "@kireal/engine";
import type { Log } from "@kireal/service-shared/log";
import { sleep } from "@kireal/service-shared/shutdown";
import { eq, isNull } from "drizzle-orm";
import type { PublicClient } from "viem";

const EVERY_MS = 5_000;
const AT_ONCE = 10;

/**
 * Reads the names and decimals of locked tokens, because the lists of locks show them. Tokens that had a report are
 * known already. Returns how many tokens it looked at.
 */
export async function readLockTokens(db: Database, client: PublicClient): Promise<number> {
  const unknown = await db
    .selectDistinct({ address: locks.token })
    .from(locks)
    .leftJoin(tokens, eq(tokens.address, locks.token))
    .where(isNull(tokens.address))
    .limit(AT_ONCE);
  if (unknown.length === 0) return 0;
  const block = await client.getBlockNumber();
  const rows = await Promise.all(
    unknown.map(async ({ address }): Promise<typeof tokens.$inferInsert> => {
      try {
        const { symbol, name, decimals } = await readTokenSafely(client, address, block);
        return { address, symbol, name, decimals };
      } catch (error) {
        // A contract can hold tokens for it without being one that a report could be made about.
        if (!(error instanceof KirealError) || isNodeTrouble(error)) throw error;
        return { address, status: error.code === "BAD_DECIMALS" ? "bad_decimals" : "not_erc20" };
      }
    }),
  );
  await db.insert(tokens).values(rows).onConflictDoNothing();
  return rows.length;
}

export async function followLockTokens(
  db: Database,
  client: PublicClient,
  log: Log,
  signal: AbortSignal,
): Promise<void> {
  while (!signal.aborted) {
    const read = await readLockTokens(db, client).catch((err) => {
      log.warn({ err }, "couldn't read the tokens of new locks");
      return 0;
    });
    // The rest of a long list comes right after it.
    if (read < AT_ONCE) await sleep(EVERY_MS, signal);
  }
}
