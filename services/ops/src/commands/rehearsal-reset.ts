import { MULTICALL3 } from "@kireal/chain";
import { sleep } from "@kireal/service-shared/shutdown";
import { createPublicClient, http, keccak256 } from "viem";
import type { Command } from "../context.ts";
import { privateChain } from "../lib/anvil.ts";

/** Multicall3 has the same code on every network. The private chain gets a copy from the testnet. */
const MULTICALL3_HASH = "0xd5c15df687b16f2ff992fc8d767b4216323184a2bbc6ee2f9c398c318e770891";
const TESTNET = "https://rpc.testnet.chain.robinhood.com";
/** What a new network doesn't have to forget: the shape of the database and the history of commands. */
const KEPT = ["schema_migrations", "ops_runs", "heartbeats"];

/**
 * Empties the private chain and the rehearsal database. Afterwards the Treasury has no funds and no transactions,
 * exactly as on a network that Kireal has never used. It refuses to run anywhere else.
 */
export const rehearsalReset: Command = async (context) => {
  const { log, life, wallets, database } = context;
  const anvil = await privateChain(context);
  const code = await createPublicClient({ transport: http(TESTNET) }).getCode({ address: MULTICALL3 });
  if (!code || keccak256(code) !== MULTICALL3_HASH) throw new Error("The testnet's Multicall3 isn't the usual one");
  await anvil.control("anvil_reset");
  await anvil.control("anvil_setCode", [MULTICALL3, code]);

  const { rows } = await database.pool.query<{ name: string }>(
    "select table_name as name from information_schema.tables where table_schema = 'public' and table_name <> all($1)",
    [KEPT],
  );
  if (rows.length === 0) throw new Error("The database has no tables yet. Deploy the API first");
  const tables = rows.map((r) => `"${r.name}"`).join(", ");
  // The indexer may be in the middle of a round about the old chain, so look again afterwards.
  for (let attempt = 1; ; attempt++) {
    await database.pool.query(`truncate ${tables} restart identity`);
    await sleep(4_000, life.signal);
    const head = await anvil.client.getBlockNumber();
    const old = await database.pool.query("select stream from chain_cursors where next_block > $1", [
      String(head + 1n),
    ]);
    if (old.rowCount === 0) break;
    if (attempt === 5) throw new Error("The indexer still writes about the old chain");
  }
  const { address } = wallets.treasury.account;
  const [nonce, balance] = await Promise.all([
    anvil.client.getTransactionCount({ address }),
    anvil.client.getBalance({ address }),
  ]);
  log.info(
    { tables: rows.length, treasury: address, nonce, balance: String(balance) },
    "the rehearsal starts from nothing",
  );
  return { passed: nonce === 0 && balance === 0n, summary: { treasury: address, nonce, balance } };
};
