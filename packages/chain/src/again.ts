import { type Address, decodeAscii, type ErrorCode, type Hex, KirealError, parseSnapshot } from "@kireal/engine";
import { locksAbi } from "@kireal/engine/abi";
import { BaseError, BlockNotFoundError, HttpRequestError, type PublicClient, RpcRequestError } from "viem";
import { type BlockRef, readBlock } from "./blocks.ts";
import { buildSnapshot } from "./build.ts";
import { isNodeTrouble } from "./clients.ts";
import { ETH, type QuoteAsset, quoteTokens, type UniswapContracts } from "./config.ts";
import type { KnownLocks } from "./excluded.ts";
import { ask, BlockReader, RequestBudget } from "./multicall.ts";
import { type V4Pool, v4PoolId } from "./pools-v4.ts";

/** Up to this many locks, all of them are read. Then nobody has to be trusted with the list of a token's own. */
const READ_ALL_LOCKS = 2_000n;

/** Why a node can't say what a report was made from. None of these says anything about the report. */
export type NodeProblemCode =
  /** It belongs to another chain. */
  | "OTHER_CHAIN"
  /** It doesn't keep this block any more, or what the contracts held at that time. */
  | "FORGOTTEN"
  /** It hasn't got as far as this block. */
  | "BEHIND"
  /** It has another block under the same number. */
  | "OTHER_BLOCK"
  /** It has had enough requests for now. */
  | "BUSY"
  /** It wants a key. */
  | "CLOSED"
  /** Nothing came back, or nothing that a node would say. */
  | "NO_ANSWER"
  /** Its answers are incomplete, or they don't fit together. */
  | "BROKEN";

export class NodeProblem extends Error {
  readonly code: NodeProblemCode;
  /** Its own chain ID, its newest block, or its own words, where they help to understand the problem. */
  readonly said: string | null;

  constructor(code: NodeProblemCode, said: string | null = null, cause?: unknown) {
    super(said === null ? code : `${code}: ${said}`, { cause });
    this.name = "NodeProblem";
    this.code = code;
    this.said = said;
  }
}

/** What an error means for somebody who chose the node that it comes from. Null if it isn't about the node. */
export function nodeProblem(error: unknown): NodeProblem | null {
  if (error instanceof NodeProblem) return error;
  if (error instanceof BlockNotFoundError) return new NodeProblem("FORGOTTEN", null, error);
  // Uniswap's own contracts gave no answer, or a sum that a contract keeps isn't the sum of its parts.
  if (error instanceof KirealError && (error.code === "UPSTREAM_UNAVAILABLE" || error.code === "INTERNAL")) {
    return new NodeProblem("BROKEN", null, error);
  }
  if (!(error instanceof BaseError)) return null;
  const rpc = error.walk((e) => e instanceof RpcRequestError) as RpcRequestError | null;
  const http = error.walk((e) => e instanceof HttpRequestError) as HttpRequestError | null;
  // A node can say anything, or nothing. What a web server says next to an HTTP status is only a page for people.
  const words = String(rpc?.details ?? "")
    .replace(/[^\x21-\x7e]+/g, " ")
    .trim()
    .slice(0, 200);
  const status = http?.status ?? rpc?.code;
  const problem = (code: NodeProblemCode) => new NodeProblem(code, words || null, error);
  if (status === 429 || status === -32_005 || /rate.?limit|too many|exceeded|capacity/i.test(words)) {
    return problem("BUSY");
  }
  if (/state|trie|header|archive|prun|histor|too old|block(?! gas)/i.test(words)) return problem("FORGOTTEN");
  if (status === 401 || status === 403 || /api.?key|auth|forbidden|denied/i.test(words)) return problem("CLOSED");
  return isNodeTrouble(error) ? problem("NO_ANSWER") : null;
}

/** What Kireal publishes about the inputs of a report. */
export interface PublishedInputs {
  /** The snapshot file, byte for byte. */
  readonly snapshot: Uint8Array;
  readonly blockHash: Hex;
  /** The file only has the IDs of its v4 pools. These are what the IDs were made from. */
  readonly v4Pools: readonly V4Pool[];
}
export interface AgainOptions {
  readonly uniswap: UniswapContracts;
  /** Where KirealLocks is on this chain, or where it will be. */
  readonly locks: Address;
  /** The IDs of a token's locks, from an index. Only used where there are too many locks to read them all. */
  readonly listLocks?: (token: Address) => Promise<readonly bigint[]>;
  readonly onProgress?: (progress: AgainProgress) => void;
}
export interface AgainProgress {
  readonly stage: "finding" | "reading" | "comparing";
  /** How many requests the node has had. */
  readonly requests: number;
}
/** A line that isn't the same in both files. Null where one of them doesn't have it. */
export interface Difference {
  readonly published: string | null;
  readonly read: string | null;
  /** The pool that the line belongs to, if there is one. */
  readonly pool: Hex | null;
}
export type Again =
  | { readonly status: "same" }
  | { readonly status: "differs"; readonly differences: readonly Difference[] }
  /** From what this node says, nobody could have made a report. */
  | { readonly status: "impossible"; readonly code: ErrorCode };

/**
 * Whether a list that somebody else made is right about a v4 pool: the token can be sold there for one of `others`, and
 * the ID really is the hash of these values.
 */
export function isPoolOf(pool: V4Pool, token: Address, others: readonly Address[]): boolean {
  const { currency0: a, currency1: b } = pool;
  return ((a === token && others.includes(b)) || (b === token && others.includes(a))) && v4PoolId(pool) === pool.id;
}

/** Counts requests and never runs out of them. */
class Counter extends RequestBudget {
  private readonly onRequest: () => void;

  constructor(onRequest: () => void) {
    super(Number.POSITIVE_INFINITY);
    this.onRequest = onRequest;
  }
  override spend(): void {
    super.spend();
    this.onRequest();
  }
}

/**
 * Reads the inputs of a published report again, at the same block, and compares them with the published ones byte for
 * byte. Fails with a NodeProblem if the node can't help, and with BAD_POOLS if the report names pools that can't be
 * its own.
 */
export async function readAgain(
  client: PublicClient,
  { snapshot, blockHash, v4Pools }: PublishedInputs,
  { uniswap, locks, listLocks, onProgress }: AgainOptions,
): Promise<Again> {
  const { chainId, block, token, quote, pools, hooked } = parseSnapshot(snapshot);
  const asset: QuoteAsset = quote.address === ETH ? "ETH" : "USDG";
  const v4 = [...pools.filter(({ kind }) => kind === "v4"), ...hooked].map(({ id }): V4Pool => {
    const pool = v4Pools.find((one) => one.id === id);
    if (!pool || !isPoolOf(pool, token.address, quoteTokens(uniswap, asset)))
      throw new KirealError("BAD_POOLS", { id });
    return pool;
  });

  let stage: AgainProgress["stage"] = "finding";
  const budget = new Counter(() => onProgress?.({ stage, requests: budget.used }));
  const enter = (next: AgainProgress["stage"]) => {
    stage = next;
    onProgress?.({ stage, requests: budget.used });
  };
  try {
    budget.spend();
    const found = await client.getChainId().catch((error) => {
      // Any address can be typed in, so this may not even be a node.
      throw nodeProblem(error) ?? new NodeProblem("NO_ANSWER", null, error);
    });
    if (BigInt(found) !== chainId) throw new NodeProblem("OTHER_CHAIN", String(found));
    if ((await findBlock(client, block, budget)).hash !== blockHash) throw new NodeProblem("OTHER_BLOCK");

    enter("reading");
    const build = (known: KnownLocks | null) =>
      buildSnapshot(client, {
        token: token.address,
        quote: asset,
        block,
        config: { chainId: Number(chainId), uniswap, poolManagerBlock: 0n },
        v4Pools: v4,
        locks: known,
        budget,
      });
    const reader = new BlockReader(client, block, budget);
    const { all, listed } = await findLocks(reader, locks, token.address, listLocks);
    const built = await (listed
      ? build(listed).catch((error) => {
          // The contract knows how much of the token it holds, so it notices when the list leaves out a lock.
          if (error instanceof KirealError && error.code === "INTERNAL") return build(all);
          throw error;
        })
      : build(all));
    // There can be several nodes behind one address.
    if (built.blockHash !== blockHash) throw new NodeProblem("OTHER_BLOCK");

    enter("comparing");
    if (sameBytes(built.bytes, snapshot)) return { status: "same" };
    return { status: "differs", differences: compare(linesOf(snapshot), linesOf(built.bytes)) };
  } catch (error) {
    const problem = nodeProblem(error);
    if (!problem && error instanceof KirealError) return { status: "impossible", code: error.code };
    // This code has read the same block for the report. If it fails now, it's because of what it got to read.
    throw problem ?? new NodeProblem("BROKEN", null, error);
  }
}

async function findBlock(client: PublicClient, number: bigint, budget: RequestBudget): Promise<BlockRef> {
  budget.spend();
  try {
    return await readBlock(client, number);
  } catch (error) {
    const problem = nodeProblem(error);
    if (problem?.code !== "FORGOTTEN") throw error;
    // Nodes say the same about a block that is still to come.
    budget.spend();
    const newest = await readBlock(client, "latest");
    throw newest.number < number ? new NodeProblem("BEHIND", String(newest.number), error) : problem;
  }
}

/** Two ways to find a token's locks. `all` reads every lock, and `listed` is null where that's no problem. */
async function findLocks(
  reader: BlockReader,
  contract: Address,
  token: Address,
  listLocks: AgainOptions["listLocks"],
): Promise<{ all: KnownLocks | null; listed: KnownLocks | null }> {
  // Its address is known from the start, but there was nothing at it before it was deployed.
  if (!(await reader.hasCode(contract))) return { all: null, listed: null };
  const all = { contract, ids: [], next: 1n };
  const [count = 0n, held = 0n] = await reader.all([
    ask(contract, locksAbi, "lockCount", []),
    ask(contract, locksAbi, "lockedOf", [token]),
  ]);
  if (count <= READ_ALL_LOCKS || held === 0n || !listLocks) return { all, listed: null };
  const ids = await listLocks(token).catch(() => null);
  return { all, listed: ids && { contract, ids, next: count + 1n } };
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, i) => byte === b[i]);

interface Line {
  readonly text: string;
  readonly pool: Hex | null;
}
/** The lines of a snapshot, by what each one is about. The last line only counts the others, so it's left out. */
function linesOf(bytes: Uint8Array): Map<string, Line> {
  const lines = new Map<string, Line>();
  let pool: Hex | null = null;
  for (const text of decodeAscii(bytes).trimEnd().split("\n").slice(0, -1)) {
    const [name = "", first = "", second = ""] = text.split(",", 3);
    if (name === "p") pool = second as Hex;
    if (name === "h") pool = first as Hex;
    // There can be many of these, and each one is about an address, a tick or a size.
    const about = name === "x" || name === "i" || name === "q" ? first : "";
    lines.set(`${pool} ${name} ${about}`, { text, pool });
  }
  return lines;
}

/** Every line that isn't the same, in the order of the published file. */
function compare(published: ReadonlyMap<string, Line>, read: ReadonlyMap<string, Line>): Difference[] {
  const places = new Map([...published.keys()].map((key, place) => [key, place]));
  const found: (Difference & { readonly place: number })[] = [];
  let last = -1;
  for (const [key, { text, pool }] of read) {
    const own = published.get(key);
    // A line that only the node has stands after the one that it follows there.
    last = places.get(key) ?? last;
    if (own?.text !== text)
      found.push({ published: own?.text ?? null, read: text, pool, place: own ? last : last + 0.5 });
  }
  for (const [key, { text, pool }] of published) {
    if (!read.has(key)) found.push({ published: text, read: null, pool, place: places.get(key) ?? 0 });
  }
  return found.sort((a, b) => a.place - b.place).map(({ place: _, ...difference }) => difference);
}
