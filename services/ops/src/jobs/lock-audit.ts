import { createHash } from "node:crypto";
import { ask, BlockReader, ETH, MAX_CALLS, mapped, RequestBudget } from "@kireal/chain";
import { locks, opsRuns, type Queries } from "@kireal/db";
import type { Address } from "@kireal/engine";
import { locksAbi } from "@kireal/engine/abi";
import { sleep } from "@kireal/service-shared/shutdown";
import { and, asc, between, desc, eq, gt, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { CommandResult, OpsContext } from "../context.ts";
import { raiseDaily } from "./daily-alarm.ts";
import { balancesOf } from "./token-balances.ts";

/** How many locks or tokens are compared at once. One question about all of them fits into one request. */
const PAGE = MAX_CALLS;
const LOCK_GAS = 20_000;
/**
 * After this many requests, no token is asked any more. 50,000 locks of as many ordinary tokens take 500. Tokens that
 * burn gas need more: one request for nine of them.
 */
const MOST_REQUESTS = 1_500;
/** How many differences of each kind are described. */
const EXAMPLES = 3;
/** How many tokens in trouble the summary of an audit has by name. */
const REMEMBERED = 200;
/** A token that was in trouble in one of so many audits isn't news. That's a day of them. */
const LAST_AUDITS = 24;
/** How often to look whether the indexer has moved on, with a pause after each time. */
const ATTEMPTS = 20;

/** What a row and the contract both say about a lock. */
const COLUMNS = {
  token: locks.token,
  creator: locks.creator,
  beneficiary: locks.beneficiary,
  pendingBeneficiary: locks.pendingBeneficiary,
  total: locks.total,
  released: locks.released,
  startAt: locks.startAt,
  cliffAt: locks.cliffAt,
  duration: locks.duration,
  transferable: locks.transferable,
};
type Field = keyof typeof COLUMNS;
type Terms = Pick<typeof locks.$inferSelect, Field>;
const FIELDS = Object.keys(COLUMNS) as Field[];

/** What is wrong with Kireal's own records. */
type OwnKind = "missingRows" | "extraRows" | "wrongRows" | "wrongSums";
/** A token can take a balance away, or not answer. Anybody can make such a token and lock it, and nobody can undo it. */
type TokenKind = "shortTokens" | "unreadableTokens";
/** Enough of those keep the audit from asking all the others. */
type Kind = OwnKind | TokenKind | "unaskedTokens";
interface Limits {
  readonly pauseMs: number;
  readonly mostRequests: number;
}

/**
 * Compares Kireal's records of all locks with the contract, and what the contract owes with the tokens that it has. The
 * chain can still replace a block that the indexer has just read, so a difference only counts if there is one again a
 * little later. This throws if a node or the database doesn't answer.
 *
 * It passes if the records are right. A token that is in trouble only raises an alarm when it wasn't during the last
 * day, because otherwise strangers could keep the alarm on forever, also with one that comes and goes. If they keep the
 * audit from asking every token, it says so once a day.
 */
export async function lockAudit(
  context: OpsContext,
  { pauseMs = 3_000, mostRequests = MOST_REQUESTS } = {},
): Promise<CommandResult> {
  const { alarms, life, log } = context;
  const limits = { pauseMs, mostRequests };
  const known = await knownTroubled(context);
  const isNews = ({ isRight, troubled }: Comparison) => !isRight || hasNew(troubled, known);
  let found = await compareAfter(-1n, context, limits);
  if (isNews(found)) {
    log.warn({ block: found.block, ...found.differences }, "the locks differ, so they're compared once more");
    await sleep(pauseMs, life.signal);
    found = await compareAfter(found.block, context, limits);
  }
  const { block, differences, examples, count, tokens, troubled } = found;
  const detail = { block, ...differences, examples: examples.join("; ") };
  const all = { count: troubled.length, hash: hashOf(troubled) };
  let isTold = true;
  // Every list of tokens is a thing of its own. Otherwise a new one could fall into the quiet time after a message.
  if (isNews(found)) isTold = await alarms.raise("LOCK_DRIFT", detail, all.hash);
  else if (differences.unaskedTokens) await raiseDaily(context, "LOCK_DRIFT", detail, "tokens that weren't asked");
  const seen = { block, locks: count, tokens, differences, examples, troubled: troubled.slice(0, REMEMBERED), all };
  return { passed: found.isRight, summary: isTold ? seen : { ...seen, untold: true } };
}

const summarySchema = z.object({
  /** The first ones by name. */
  troubled: z.array(z.string()),
  /** What stands for all of them, however many there are. */
  all: z.object({ hash: z.string() }),
});
interface Known {
  readonly names: ReadonlySet<string>;
  readonly hashes: ReadonlySet<string>;
}

/** The tokens that were in trouble in the last audits that passed. If nobody was told about them, they are still news. */
async function knownTroubled({ database: { db } }: OpsContext): Promise<Known> {
  const last = await db
    .select({ summary: opsRuns.summary })
    .from(opsRuns)
    .where(and(eq(opsRuns.command, "lock-audit"), eq(opsRuns.passed, true), sql`not ${opsRuns.summary} ? 'untold'`))
    .orderBy(desc(opsRuns.startedAt))
    .limit(LAST_AUDITS);
  const read = last.flatMap(({ summary }) => summarySchema.safeParse(summary).data ?? []);
  return {
    names: new Set(read.flatMap(({ troubled }) => troubled)),
    hashes: new Set(read.map(({ all }) => all.hash)),
  };
}
const hashOf = (tokens: readonly Address[]) => createHash("sha256").update(tokens.toSorted().join()).digest("hex");

/**
 * Whether one of these tokens can be new. Only the first ones are known by name. If the others aren't exactly the same
 * as in one of the last audits, a new one could hide among them.
 */
const hasNew = (troubled: readonly Address[], { names, hashes }: Known): boolean =>
  troubled.some((token) => !names.has(token)) && !hashes.has(hashOf(troubled));

/** Waits for a block after `after`. If the indexer stands still, everything is compared again where it is. */
async function compareAfter(after: bigint, context: OpsContext, limits: Limits): Promise<Comparison> {
  const { signal } = context.life;
  for (let left = ATTEMPTS; ; left--) {
    signal.throwIfAborted();
    const found = await compare(left > 1 ? after : -1n, context, limits);
    if (found) return found;
    if (left === 1) throw new Error("The locks in the database don't belong to the block that the indexer names");
    await sleep(limits.pauseMs, signal);
  }
}

/** Null if the rows can't be compared yet, or are still about `after`. */
function compare(after: bigint, context: OpsContext, { mostRequests }: Limits): Promise<Comparison | null> {
  // Within this transaction the cursor and all rows stay as they are now, however long the contract takes to answer.
  return context.database.db.transaction(
    async (tx) => {
      const { rows } = await tx.execute<{ block: string; isBehind: boolean }>(sql`
        select head_block as block, exists (select 1 from lock_events where block_number > head_block) as "isBehind"
        from chain_cursors where stream = 'locks'`);
      const [cursor] = rows;
      if (!cursor) throw new Error("The indexer hasn't looked for locks yet");
      // If the chain has become shorter, the rows from blocks that are gone stay there until the next round.
      if (cursor.isBehind || BigInt(cursor.block) <= after) return null;
      const comparison = new Comparison(context, tx, BigInt(cursor.block), mostRequests);
      await comparison.run();
      return comparison;
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

/**
 * Which of these tokens the contract has less of than it owes, at one block. A token that doesn't say how much of it the
 * contract has is one of them, because nobody can know that everything is still there.
 */
export async function shortTokens(
  { chain, client, contracts }: Pick<OpsContext, "chain" | "client" | "contracts">,
  tokens: readonly Address[],
): Promise<readonly Address[]> {
  const budget = new RequestBudget(Number.POSITIVE_INFINITY);
  const block = await client.getBlockNumber();
  const reader = new BlockReader(client, block, budget);
  const [debts, balances] = await Promise.all([
    reader.all(tokens.map((token) => ask(contracts.locks, locksAbi, "lockedOf", [token]))),
    balancesOf({ chain, client }, contracts.locks, tokens, { block, budget }),
  ]);
  return tokens.filter((_, i) => {
    const [owed, has] = [debts[i] as bigint, balances[i]];
    return owed > 0n && !(typeof has === "bigint" && has >= owed);
  });
}

const lower = (address: Address) => address.toLowerCase() as Address;

/** The rows that one transaction sees, next to the contract at one block. */
class Comparison {
  /** How many locks the contract has, and how many tokens they are about. */
  count = 0;
  tokens = 0;
  /** How often each kind of difference was found. */
  readonly differences: Partial<Record<Kind, number>> = {};
  /** The first ones of each kind. Without any, there is no difference. */
  readonly examples: string[] = [];
  /** Every token that doesn't have what the contract owes, or doesn't say it. */
  readonly troubled: Address[] = [];
  private readonly contract: Address;
  private readonly budget = new RequestBudget(Number.POSITIVE_INFINITY);
  private readonly reader: BlockReader;

  constructor(
    private readonly context: OpsContext,
    private readonly tx: Queries,
    readonly block: bigint,
    private readonly mostRequests: number,
  ) {
    this.contract = context.contracts.locks;
    this.reader = new BlockReader(context.client, block, this.budget);
  }

  async run(): Promise<void> {
    // Before the launch there is no contract. Then there must be no locks either.
    const exists = await this.reader.hasCode(this.contract);
    const [newest = 0n] = exists ? await this.reader.all([ask(this.contract, locksAbi, "lockCount", [])]) : [];
    this.count = Number(newest);
    await this.findExtraRows(newest);
    for (let from = 1n; from <= newest; from += BigInt(PAGE)) await this.compareRows(from, newest);
    if (exists) await this.compareTokens();
  }

  /** Whether every one of Kireal's own records says what the contract says. */
  get isRight(): boolean {
    const { missingRows, extraRows, wrongRows, wrongSums } = this.differences;
    return !(missingRows || extraRows || wrongRows || wrongSums);
  }

  private add(kind: Kind, example: string, times = 1): void {
    const before = this.differences[kind] ?? 0;
    this.differences[kind] = before + times;
    if (before < EXAMPLES) this.examples.push(example);
  }
  private addToken(kind: TokenKind, token: Address, example: string): void {
    this.add(kind, example);
    this.troubled.push(token);
  }

  /** The contract counts its locks from 1 on. */
  private async findExtraRows(newest: bigint): Promise<void> {
    const [first] = await this.tx
      .select({ id: locks.id, all: sql<number>`(count(*) over ())::integer` })
      .from(locks)
      .where(or(lt(locks.id, 1n), gt(locks.id, newest)))
      .orderBy(asc(locks.id))
      .limit(1);
    if (first) this.add("extraRows", `lock ${first.id} is in the table, but not in the contract`, first.all);
  }

  /** One page of locks, field by field. */
  private async compareRows(from: bigint, newest: bigint): Promise<void> {
    this.context.life.signal.throwIfAborted();
    const ids = Array.from({ length: PAGE }, (_, i) => from + BigInt(i)).filter((id) => id <= newest);
    const [rows, terms, offers] = await Promise.all([
      this.tx
        .select({ id: locks.id, ...COLUMNS })
        .from(locks)
        .where(between(locks.id, from, from + BigInt(PAGE) - 1n)),
      this.reader.all(
        ids.map((id) =>
          mapped(
            ask(this.contract, locksAbi, "getLock", [id], LOCK_GAS),
            (lock): Omit<Terms, "pendingBeneficiary"> => ({
              token: lower(lock.token),
              creator: lower(lock.creator),
              beneficiary: lower(lock.beneficiary),
              total: lock.total,
              released: lock.released,
              startAt: Number(lock.start),
              cliffAt: Number(lock.cliff),
              duration: Number(lock.duration),
              transferable: lock.transferable,
            }),
          ),
        ),
      ),
      this.reader.all(
        ids.map((id) =>
          mapped(ask(this.contract, locksAbi, "pendingBeneficiary", [id]), (to) => (to === ETH ? null : lower(to))),
        ),
      ),
    ]);
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const [i, id] of ids.entries()) {
      const row = byId.get(id);
      if (!row) {
        this.add("missingRows", `lock ${id} is in the contract, but not in the table`);
        continue;
      }
      const real = { ...terms[i], pendingBeneficiary: offers[i] } as Terms;
      const wrong = FIELDS.filter((field) => row[field] !== real[field]);
      if (wrong.length === 0) continue;
      const facts = wrong.map((field) => `${field} is ${row[field]} in the table and ${real[field]} in the contract`);
      this.add("wrongRows", `lock ${id}: ${facts.join(", ")}`);
    }
  }

  /** What the contract still owes of each token. It keeps this sum itself. */
  private async compareTokens(): Promise<void> {
    for (let last = "" as Address; ; ) {
      this.context.life.signal.throwIfAborted();
      const page = await this.tx
        .select({ token: locks.token, left: sql`sum(${locks.total} - ${locks.released})`.mapWith(BigInt) })
        .from(locks)
        .where(gt(locks.token, last))
        .groupBy(locks.token)
        .orderBy(asc(locks.token))
        .limit(PAGE);
      const end = page.at(-1);
      if (!end) return;
      last = end.token;
      this.tokens += page.length;
      const sums = await this.reader.all(page.map(({ token }) => ask(this.contract, locksAbi, "lockedOf", [token])));
      const debts = page.map(({ token, left }, i) => ({ token, left, owed: sums[i] as bigint }));
      for (const { token, left, owed } of debts) {
        if (owed !== left) this.add("wrongSums", `the contract owes ${owed} of ${token}, and the table says ${left}`);
      }
      await this.compareBalances(debts.filter(({ owed }) => owed > 0n));
    }
  }

  /** Whether the contract has the tokens that it owes. What a token answers is up to whoever made it. */
  private async compareBalances(debts: readonly { readonly token: Address; readonly owed: bigint }[]): Promise<void> {
    if (debts.length === 0) return;
    const tokens = debts.map(({ token }) => token);
    const limits = { block: this.block, budget: this.budget, most: this.mostRequests };
    const balances = await balancesOf(this.context, this.contract, tokens, limits);
    const unasked = balances.filter((has) => has === "unasked").length;
    if (unasked > 0) this.add("unaskedTokens", "too many tokens don't answer, so the others weren't asked", unasked);
    for (const [i, { token, owed }] of debts.entries()) {
      const has = balances[i] ?? null;
      if (has === "unasked") continue;
      if (has === null) {
        this.addToken("unreadableTokens", token, `${token} doesn't say how much of it the contract has`);
      } else if (has < owed) {
        this.addToken("shortTokens", token, `the contract has ${has} of ${token}, and owes ${owed}`);
      }
    }
  }
}
