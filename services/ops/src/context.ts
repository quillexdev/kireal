import { type ChainConfig, createRpc, isNodeTrouble, type KirealContracts } from "@kireal/chain";
import { type Connection, connect, opsRuns } from "@kireal/db";
import { Alarms } from "@kireal/service-shared/alarms";
import { chainVars, readChain, secondSourceVars, variable, volumeVars } from "@kireal/service-shared/env";
import { jsonValue } from "@kireal/service-shared/json";
import { type Log, scrub } from "@kireal/service-shared/log";
import type { Life } from "@kireal/service-shared/shutdown";
import { assertChain, type Context, start } from "@kireal/service-shared/start";
import { eq } from "drizzle-orm";
import type { PublicClient } from "viem";
import { z } from "zod";
import { readWallets, type Wallets, walletVars } from "./lib/wallets.ts";

export const opsVars = {
  ...chainVars,
  ...secondSourceVars,
  ...volumeVars,
  ...walletVars,
  PUBLIC_API_URL: variable.url,
  /** Signs requests to the API, so that it knows them. */
  INTERNAL_HMAC_SECRET: z.string().min(32),
  WEB_URL: variable.url,
  EXPLORER_URL: variable.url.optional(),
  EXPLORER_API_URL: variable.url.optional(),
  /** The compiled contracts, next to the bundle in the image. */
  CONTRACTS_DIR: z.string().default("/app/contracts"),
  /** Where staging and production ask each other how far the launch is. */
  PEER_API_URL: variable.url.optional(),
  /** Signs the cookie with which Kireal's own tests see what is still closed. The website has the same one. */
  PREVIEW_SECRET: z.string().min(32).optional(),
  ALERT_WEBHOOK_URL: variable.url.optional(),
  /** The volume of this service, for pictures and other files that scripts/ops.mjs can bring from there. */
  DATA_DIR: z.string().default("/data"),
  /** On the same volume. The database is on another one. */
  BACKUP_DIR: z.string().default("/data/backups"),
};
type OpsEnv = Context<typeof opsVars>["env"];

/** Everything that a command can use. Only `ops` has wallets. */
export interface OpsContext {
  readonly env: OpsEnv;
  readonly log: Log;
  readonly life: Life;
  readonly chain: ChainConfig;
  readonly contracts: KirealContracts;
  readonly client: PublicClient;
  readonly database: Connection;
  readonly alarms: Alarms;
  readonly wallets: Wallets;
}
export interface CommandResult {
  readonly passed: boolean;
  /** Kept in ops_runs and shown on the launch page. It never holds a secret. */
  readonly summary: Record<string, unknown>;
}
export type Command = (context: OpsContext, args: readonly string[]) => Promise<CommandResult>;

/**
 * Runs one command with everything it needs, keeps a record of it, and ends the process with its result. With
 * `asksNode`, it looks first whether there is a node, and whether that belongs to the right network. A service `goesOn`
 * until somebody ends it. Any other command has failed then.
 */
export function runWithContext(
  name: string,
  command: Command,
  args: readonly string[],
  { asksNode = false, goesOn = false } = {},
): Promise<void> {
  const run = async ({ env, log, life }: Pick<OpsContext, "env" | "log" | "life">) => {
    const { config, contracts } = readChain(env);
    const client = createRpc(env.RPC_URLS_A);
    const database = connect(env.DATABASE_URL, {
      name: `ops ${name}`,
      max: 5,
      onError: (err) => log.warn({ err }, "a database connection broke"),
    });
    life.onExit("database", database.close);
    const wallets = readWallets(env, config);
    const alarms = new Alarms(env.APP_ENV, log, database.db, env.ALERT_WEBHOOK_URL);
    const context: OpsContext = { env, log, life, chain: config, contracts, client, database, alarms, wallets };
    const work = async () => {
      if (asksNode) await findNode(context, name);
      return command(context, args);
    };
    const { passed, summary } = await recorded(context, name, work, args);
    log.info({ command: name, passed, summary: jsonValue(summary) }, passed ? "passed" : "failed");
    if (passed) await life.stop(`${name} is done`);
    else await life.stop(`${name} failed`, new Error(`${name} failed`));
  };
  return start("ops", opsVars, run, { goesOn });
}

async function findNode({ chain, client }: OpsContext, name: string): Promise<void> {
  try {
    await assertChain(client, chain.chainId, "RPC_URLS_A");
  } catch (cause) {
    if (!isNodeTrouble(cause)) throw cause;
    throw new Error(`No node of RPC_URLS_A answers. "${name}" needs one, so it hasn't done anything`, { cause });
  }
}

/**
 * The database may not have its tables yet, or may be the thing that is broken. The command matters more. Its arguments
 * stay in the record until it has a result, so that a run that was interrupted still says what it was about.
 */
export async function recorded(
  { database: { db }, env, log }: OpsContext,
  command: string,
  run: () => Promise<CommandResult>,
  args: readonly string[] = [],
): Promise<CommandResult> {
  const lost = (err: unknown) => void log.warn({ err }, "couldn't record this command");
  // The address of a node can hold a key. It can be an argument, and errors repeat it.
  const about = args.length > 0 ? { args: args.map(scrub) } : {};
  const [row] = (await db
    .insert(opsRuns)
    .values({ command, commit: env.APP_COMMIT, summary: about })
    .returning({ id: opsRuns.id })
    .catch(lost)) ?? [undefined];
  const finish = async (result: CommandResult) => {
    if (!row) return;
    const values = { passed: result.passed, summary: jsonValue(result.summary), finishedAt: new Date() };
    await db.update(opsRuns).set(values).where(eq(opsRuns.id, row.id)).catch(lost);
  };
  try {
    const result = await run();
    await finish(result);
    return result;
  } catch (error) {
    const message = error instanceof Error ? scrub(error.message).slice(0, 500) : "unknown";
    await finish({ passed: false, summary: { ...about, error: message } });
    throw error;
  }
}
