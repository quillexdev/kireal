import { MULTICALL3 } from "@kireal/chain";
import { sleep } from "@kireal/service-shared/shutdown";
import { createPublicClient, http, keccak256 } from "viem";
import { z } from "zod";
import type { Command } from "../context.ts";

/** Multicall3 has the same code on every network. The private chain gets a copy from the testnet. */
const MULTICALL3_HASH = "0xd5c15df687b16f2ff992fc8d767b4216323184a2bbc6ee2f9c398c318e770891";
const TESTNET = "https://rpc.testnet.chain.robinhood.com";

/**
 * Empties the private chain and the rehearsal database. Afterwards the Treasury has no funds and no transactions,
 * exactly as on a network that Kireal has never used. It refuses to run anywhere else.
 */
export const rehearsalReset: Command = async ({ env, log, life, chain, client, wallets, database: { pool } }) => {
  if (env.APP_ENV !== "rehearsal") throw new Error("Only the rehearsal environment can be emptied");
  const url = z.url().parse(process.env.ANVIL_URL);
  const anvil = createPublicClient({ transport: http(url, { retryCount: 0 }) });
  const control = (method: string, params: unknown[]) => anvil.request({ method, params } as never);
  const version = await anvil.request({ method: "web3_clientVersion" });
  if (!version.startsWith("anvil/") || (await anvil.getChainId()) !== chain.chainId) {
    throw new Error("ANVIL_URL isn't the private chain");
  }

  const code = await createPublicClient({ transport: http(TESTNET) }).getCode({ address: MULTICALL3 });
  if (!code || keccak256(code) !== MULTICALL3_HASH) throw new Error("The testnet's Multicall3 isn't the usual one");
  await control("anvil_reset", []);
  await control("anvil_setCode", [MULTICALL3, code]);

  // The indexer may be in the middle of a round about the old chain, so look again afterwards.
  const { rows } = await pool.query<{ name: string }>(
    "select table_name as name from information_schema.tables where table_schema = 'public' and table_name not in ('schema_migrations', 'ops_runs', 'heartbeats')",
  );
  const tables = rows.map((r) => `"${r.name}"`).join(", ");
  for (let attempt = 1; ; attempt++) {
    await pool.query(`truncate ${tables} restart identity`);
    await sleep(4_000, life.signal);
    const head = await anvil.getBlockNumber({ cacheTime: 0 });
    const old = await pool.query("select stream from chain_cursors where next_block > $1", [String(head + 1n)]);
    if (old.rowCount === 0) break;
    if (attempt === 5) throw new Error("The indexer still writes about the old chain");
  }
  const treasury = wallets.treasury.account.address;
  const [nonce, balance] = await Promise.all([
    client.getTransactionCount({ address: treasury }),
    client.getBalance({ address: treasury }),
  ]);
  log.info({ tables: rows.length, treasury, nonce, balance: String(balance) }, "the rehearsal starts from nothing");
  return { passed: nonce === 0 && balance === 0n, summary: { treasury, nonce, balance } };
};
