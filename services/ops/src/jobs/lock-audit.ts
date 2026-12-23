import { ask, BlockReader, ETH, erc20Abi, MAX_CALLS, mapped, RequestBudget } from "@kireal/chain";
import { locks, opsRuns, type Queries } from "@kireal/db";
import type { Address } from "@kireal/engine";
import { locksAbi } from "@kireal/engine/abi";
import { sleep } from "@kireal/service-shared/shutdown";
import { and, asc, between, desc, eq, gt, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { CommandResult, OpsContext } from "../context.ts";

/** How many locks or tokens are compared at once. One question about all of them fits into one request. */
const PAGE = MAX_CALLS;
const LOCK_GAS = 20_000;
const BALANCE_GAS = 100_000;
/**
 * A token that burns gas or answers with megabytes takes a request of its own. After this many requests, no token is
 * asked any more. 50,000 locks of as many ordinary tokens take 500.
 */
const MOST_REQUESTS = 1_500;
/** How many differences of each kind are described. */
const EXAMPLES = 3;
/** So many tokens in trouble are remembered until the next audit. */
const REMEMBERED = 200;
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

/**
 * Compares Kireal's records of all locks with the contract, and what the contract owes with the tokens that it has. The
 * chain can still replace a block that the indexer has just read, so a difference only counts if there is one again a
 * little later. This throws if a node or the database doesn't answer.
 *
 * It passes if the records are right. A token that is in trouble only raises an alarm when it's new, because otherwise
 * strangers could keep the alarm on forever.
 */
export async function lockAudit(context: OpsContext, { pauseMs = 3_000 } = {}): Promise<CommandResult> {
  const { alarms, life, log } = context;
  const known = await lastTroubled(context);
  const isNews = ({ isRight, troubled }: Comparison) => !isRight || troubled.some((token) => !known.has(token));
  let found = await compareAfter(-1n, context, pauseMs);
  if (isNews(found)) {
    log.warn({ block: found.block, ...found.differences }, "the locks differ, so they're compared once more");
    await sleep(pauseMs, life.signal);
    found = await compareAfter(found.block, context, pauseMs);
  }
  const { block, differences, examples, count, tokens, troubled } = found;
  if (isNews(found)) await alarms.raise("LOCK_DRIFT", { block, ...differences, examples: examples.join("; ") });
  return { passed: found.isRight, summary: { block, locks: count, tokens, differences, examples, troubled } };
}

/** The tokens that were already in trouble when the audit passed last. */
async function lastTroubled({ database: { db } }: OpsContext): Promise<ReadonlySet<string>> {
  const [last] = await db
    .select({ summary: opsRuns.summary })
    .from(opsRuns)
    .where(and(eq(opsRuns.command, "lock-audit"), eq(opsRuns.passed, true)))
    .orderBy(desc(opsRuns.startedAt))
    .limit(1);
  const read = z.object({ troubled: z.array(z.string()) }).safeParse(last?.summary);
  return new Set(read.success ? read.data.troubled : []);
}

/** Waits for a block after `after`. If the indexer stands still, everything is compared again where it is. */
async function compareAfter(after: bigint, context: OpsContext, pauseMs: number): Promise<Comparison> {
  const { signal } = context.life;
  for (let left = ATTEMPTS; ; left--) {
    signal.throwIfAborted();
    const found = await compare(left > 1 ? after : -1n, context);
    if (found) return found;
    if (left === 1) throw new Error("The locks in the database don't belong to the block that the indexer names");
    await sleep(pauseMs, signal);
  }
}

/** Null if the rows can't be compared yet, or are still about `after`. */
function compare(after: bigint, context: OpsContext): Promise<Comparison | null> {
  // Within this transaction the cursor and all rows stay as they are now, however long the contract takes to answer.
  return context.database.db.transaction(
    async (tx) => {
      const { rows } = await tx.execute<{ block: string; isBehind: boolean }>(sql`
        select head_block as block, exists (select 1 from lock_events where block_number > head_block) as "isBehind"
        from chain_cursors where stream = 'locks'`);
      const [cursor] = rows;
      if (!cursor) throw new Error("The indexer hasn't looked for locks yet");
      // When blocks become final, the cursor goes back to them. The rows from newer blocks stay until the next round.
      if (cursor.isBehind || BigInt(cursor.block) <= after) return null;
      const comparison = new Comparison(context, tx, BigInt(cursor.block));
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
  const reader = new BlockReader(client, await client.getBlockNumber(), budget);
  const [debts, balances] = await Promise.all([
    reader.all(tokens.map((token) => ask(contracts.locks, locksAbi, "lockedOf", [token]))),
    reader.limited(
      chain.uniswap.multicall,
      tokens.map((token) => ask(token, erc20Abi, "balanceOf", [contracts.locks], BALANCE_GAS)),
    ),
  ]);
  return tokens.filter((_, i) => {
    const [owed, has] = [debts[i] as bigint, balances[i]];
    return owed > 0n && !(has?.ok && has.value >= owed);
  });
}

const lower = (address: Address) => address.toLowerCase() as Address;

/** The rows that one transaction sees, next to the contract at one block. */
class Comparison {
  /** How many locks the contract has, and how many tokens they are about. */
  count = 0;
  tokens = 0;
  /** How often each kind of difference was found. */
  readonly differences: Partial<Record<OwnKind | TokenKind, number>> = {};
  /** The first ones of each kind. Without any, there is no difference. */
  readonly examples: string[] = [];
  /** The first tokens that don't have what the contract owes, or don't say it. */
  readonly troubled: Address[] = [];
  private readonly contract: Address;
  private readonly budget = new RequestBudget(Number.POSITIVE_INFINITY);
  private readonly reader: BlockReader;

  constructor(
    private readonly context: OpsContext,
    private readonly tx: Queries,
    readonly block: bigint,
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

  private add(kind: OwnKind | TokenKind, example: string, times = 1): void {
    const before = this.differences[kind] ?? 0;
    this.differences[kind] = before + times;
    if (before < EXAMPLES) this.examples.push(example);
  }
  private addToken(kind: TokenKind, token: Address, example: string): void {
    this.add(kind, example);
    if (this.troubled.length < REMEMBERED) this.troubled.push(token);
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
    if (this.budget.used > MOST_REQUESTS) {
      this.add("unreadableTokens", "too many tokens don't answer, so the others weren't asked", debts.length);
      return;
    }
    const answers = await this.reader.limited(
      this.context.chain.uniswap.multicall,
      debts.map(({ token }) => ask(token, erc20Abi, "balanceOf", [this.contract], BALANCE_GAS)),
    );
    for (const [i, { token, owed }] of debts.entries()) {
      const answer = answers[i];
      if (!answer?.ok) {
        this.addToken("unreadableTokens", token, `${token} doesn't say how much of it the contract has`);
      } else if (answer.value < owed) {
        this.addToken("shortTokens", token, `the contract has ${answer.value} of ${token}, and owes ${owed}`);
      }
    }
  }
}
