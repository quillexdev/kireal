import { isDeepStrictEqual } from "node:util";
import { BlockReader, ETH, openV4Pools, RequestBudget, v4PoolId } from "@kireal/chain";
import { opsRuns, v4Pools } from "@kireal/db";
import type { Hex } from "@kireal/engine";
import { and, between, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { CommandResult, OpsContext } from "../context.ts";
import { contentsOf, finalBlock } from "../lib/index-contents.ts";
import { anchorCheck } from "./anchor-check.ts";
import { raiseDaily } from "./daily-alarm.ts";
import { type Piece, type Pool, SecondSource } from "./second-source.ts";

const MINUTE = 60_000;
/** So many wrong pools are remembered until they're right. If there are more, the check doesn't go past them. */
const REMEMBERED = 100;
/** How many pools or reports an alarm names. */
const EXAMPLES = 3;

const wrongSchema = z.object({
  id: z.templateLiteral(["0x", z.string()]),
  is: z.enum(["missing", "extra", "different"]),
  /** Where the second source has it. If that has none, the block in its row. */
  block: z.coerce.bigint(),
});
type Wrong = Readonly<z.infer<typeof wrongSchema>>;
const lastSchema = z.object({ to: z.coerce.bigint(), wrong: z.array(wrongSchema), contents: z.unknown() });
type Last = Readonly<Pick<z.infer<typeof lastSchema>, "to" | "wrong">>;

/**
 * Compares the v4 pools in the table with what the second source says, from where the last run has ended. PoolManager
 * has no list of its pools, and the indexer asks the first source once about each block. Without this check, nobody
 * would ever notice a pool that the first source has left out.
 *
 * The first walk over all blocks takes many runs, because no run takes much more than `mostMs` and `mostRequests`. One
 * that ends there has passed too. Its summary says how far it has come, and `unfinished` brings the job back sooner.
 * The walk begins again if the rows that were already right aren't the same any more.
 *
 * Every run also compares the first anchors of all reports, before the walk, so that a node that doesn't answer can't
 * make it lose what the walk has reached.
 */
export async function indexCheck(
  context: OpsContext,
  { mostMs = 10 * MINUTE, mostRequests = 1_000 } = {},
): Promise<CommandResult> {
  const { chain, database } = context;
  const next = await finalBlock(database, "v4-pools");
  if (next === null) throw new Error("The indexer hasn't looked for pools yet");
  const [first, end] = [chain.poolManagerBlock, next - 1n];
  const anchors = await compareAnchors(context);
  const last = await lastRun(context, first, end);
  const source = new SecondSource(context, { mostMs, mostRequests });
  const walk = new Walk(context, source, last.to, end, await stillWrong(context, last.wrong));
  const problem = await walk.run();
  const { to, pools, wrong } = walk;
  if (wrong.size > 0) await tell(context, [...wrong.values()]);
  return {
    passed: wrong.size === 0 && !anchors?.wrong && problem === null,
    summary: {
      anchors,
      ...{ from: last.to + 1n, to, end, percent: percentOf(to - first + 1n, end - first + 1n), unfinished: to < end },
      ...{ pools, contents: await contentsOf(database, "v4-pools", to + 1n), requests: source.requests },
      nodes: source.nodes.map(({ host, requests, leftOut = null }) => ({ host, requests, leftOut })),
      wrong: [...wrong.values()].slice(0, REMEMBERED),
      problem,
    },
  };
}

/** How many reports were compared, and how many of them have another first anchor in the table than in the contract. */
async function compareAnchors(context: OpsContext) {
  const found = await anchorCheck(context);
  if (!found) return null;
  const { reports, wrong } = found;
  const examples = wrong.slice(0, EXAMPLES);
  const detail = { anchors: wrong.length, examples };
  // The same reports stand for the same trouble.
  if (wrong.length > 0) await raiseDaily(context, "INDEX_GAP", detail, `${wrong.length} anchors, ${examples.join()}`);
  return { reports, wrong: wrong.length, examples };
}

/** With one decimal, rounded down, so that 100 means all of them. */
const percentOf = (done: bigint, all: bigint) => (all > 0n ? Number((done * 1_000n) / all) / 10 : 100);

/** What the last run has found. If the index has begun again since then, that says nothing any more. */
async function lastRun({ database }: OpsContext, first: bigint, end: bigint): Promise<Last> {
  const [run] = await database.db
    .select({ summary: opsRuns.summary })
    .from(opsRuns)
    .where(and(eq(opsRuns.command, "index-check"), sql`${opsRuns.summary} ? 'to'`))
    .orderBy(desc(opsRuns.startedAt), desc(opsRuns.id))
    .limit(1);
  const read = lastSchema.safeParse(run?.summary);
  if (!read.success || read.data.to > end) return { to: first - 1n, wrong: [] };
  const { to, wrong, contents } = read.data;
  // Whoever repairs the index lets it read old blocks again, and it may leave out something else this time.
  const isSame = isDeepStrictEqual(await contentsOf(database, "v4-pools", to + 1n), contents);
  return { to: isSame ? to : first - 1n, wrong };
}

/** This needs no node, because what the chain says about these pools doesn't change any more. */
async function stillWrong({ database: { db } }: OpsContext, wrong: readonly Wrong[]): Promise<Wrong[]> {
  const ids = wrong.map(({ id }) => id);
  const rows = byId(await db.select().from(v4Pools).where(inArray(v4Pools.id, ids)));
  return wrong.filter(({ id, is, block }) => {
    const row = rows.get(id);
    if (is === "extra") return row !== undefined;
    // The ID of a pool stands for everything else that its row says.
    return row?.blockNumber !== block || v4PoolId(row) !== id;
  });
}

/** The same news about the same pools comes once a day. */
async function tell(context: OpsContext, wrong: readonly Wrong[]): Promise<void> {
  const count = (kind: Wrong["is"]) => wrong.filter(({ is }) => is === kind).length;
  const blocks = wrong.map(({ block }) => block).sort((a, b) => (a < b ? -1 : 1));
  const detail = {
    ...{ from: blocks[0], to: blocks.at(-1) },
    ...{ missing: count("missing"), extra: count("extra"), different: count("different") },
    examples: wrong.slice(0, EXAMPLES).map(({ id, is }) => `${id} is ${is}`),
  };
  const { from, to, missing, extra, different } = detail;
  await raiseDaily(context, "INDEX_GAP", detail, `${missing}, ${extra} and ${different} pools from ${from} to ${to}`);
}

/** Goes from one block to the next ones, as far as this run may. */
class Walk {
  pools = 0;
  readonly wrong: Map<Hex, Wrong>;

  constructor(
    private readonly context: OpsContext,
    private readonly source: SecondSource,
    /** The last block that has been compared. */
    public to: bigint,
    private readonly end: bigint,
    wrong: readonly Wrong[],
  ) {
    this.wrong = new Map(wrong.map((one) => [one.id, one]));
  }

  /** Says why it couldn't go on, or null if it has come to the end or to the limits of this run. */
  async run(): Promise<string | null> {
    if (this.source.nodes.length === 0) return "There is no second source here, because RPC_URLS_B is empty";
    while (this.to < this.end && !this.source.isOver) {
      const from = this.to + 1n;
      const isRead = await this.step(from);
      if (this.wrong.size > REMEMBERED) return `Too many pools are wrong, so it doesn't go past the block ${from}`;
      if (!isRead && !this.source.isOver) return `No node of the second source says which pools the block ${from} has`;
    }
    return null;
  }

  /** Whether one of the nodes has said something about the blocks after this one. */
  private async step(from: bigint): Promise<boolean> {
    for (const node of this.source.nodes) {
      const piece = await this.source.ask(node, from, this.end);
      if (!piece) continue;
      const found = await this.compare(from, piece);
      if (!found) {
        this.source.leaveOut(node, "Its events don't fit the pools that the chain has", from);
        continue;
      }
      for (const one of found) this.wrong.set(one.id, one);
      this.pools += piece.pools.length;
      if (this.wrong.size <= REMEMBERED) this.to = piece.to;
      return true;
    }
    return false;
  }

  /**
   * What is wrong with the rows of these blocks. Null if it's the node that is wrong: some leave events out, for example
   * all of the older ones, and what isn't in such an answer proves nothing. PoolManager itself knows which pools exist.
   */
  private async compare(from: bigint, { pools, to }: Piece): Promise<Wrong[] | null> {
    const { db } = this.context.database;
    const rows = await db
      .select()
      .from(v4Pools)
      .where(between(v4Pools.blockNumber, from, to));
    const [kept, said] = [byId(rows), byId(pools)];
    const missing = pools.filter(({ id }) => !kept.has(id));
    const extra = rows.filter(({ id }) => !said.has(id));
    const different = pools.filter((pool) => kept.has(pool.id) && !isDeepStrictEqual(kept.get(pool.id), pool));
    const existing = await this.existing([...missing, ...extra]);
    if (extra.some(({ id }) => existing.has(id)) || missing.some(({ id }) => !existing.has(id))) return null;
    const as = (is: Wrong["is"]) => (pool: Pool) => ({ id: pool.id, is, block: pool.blockNumber });
    return [...missing.map(as("missing")), ...extra.map(as("extra")), ...different.map(as("different"))];
  }

  private async existing(pools: readonly Pool[]): Promise<ReadonlySet<Hex>> {
    if (pools.length === 0) return new Set();
    const { chain, client } = this.context;
    const budget = new RequestBudget(Number.POSITIVE_INFINITY);
    const reader = new BlockReader(client, await client.getBlockNumber(), budget);
    const open = await openV4Pools(reader, chain.uniswap.poolManager, ETH, pools);
    return new Set(open.filter(({ sqrtPrice }) => sqrtPrice > 0n).map(({ key }) => key.id));
  }
}
const byId = (pools: readonly Pool[]) => new Map(pools.map((pool) => [pool.id, pool]));
