import { readBlock, readTokenSafely } from "@kireal/chain";
import { type Database, locks, tokens } from "@kireal/db";
import { KirealError } from "@kireal/engine";
import type { Log } from "@kireal/service-shared/log";
import { sleep } from "@kireal/service-shared/shutdown";
import { eq, isNull } from "drizzle-orm";
import type { PublicClient } from "viem";

const EVERY_MS = 5_000;
const AT_ONCE = 10;
/** What a contract that holds locked tokens can turn out to be. Any other error says nothing about it. */
const NO_TOKEN = ["TOKEN_NOT_FOUND", "NOT_ERC20", "BAD_DECIMALS"];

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
  const { number: block } = await readBlock(client, "latest");
  const results = await Promise.allSettled(
    unknown.map(async ({ address }): Promise<typeof tokens.$inferInsert> => {
      try {
        const { symbol, name, decimals } = await readTokenSafely(client, address, block);
        return { address, symbol, name, decimals };
      } catch (error) {
        // A contract can hold tokens for it without being one that a report could be made about.
        if (!(error instanceof KirealError) || !NO_TOKEN.includes(error.code)) throw error;
        return { address, status: error.code === "BAD_DECIMALS" ? "bad_decimals" : "not_erc20" };
      }
    }),
  );
  const rows = results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
  if (rows.length > 0) await db.insert(tokens).values(rows).onConflictDoNothing();
  // One that can't be read doesn't keep the others from getting their names.
  const failed = results.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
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
