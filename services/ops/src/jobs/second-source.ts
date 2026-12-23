import { LogReader, poolManagerAbi, RPC_TIMEOUT_MS } from "@kireal/chain";
import type { v4Pools } from "@kireal/db";
import { poolRows } from "@kireal/indexer/v4-pools";
import { scrub } from "@kireal/service-shared/log";
import { sleep } from "@kireal/service-shared/shutdown";
import { BaseError, createPublicClient, http, type PublicClient } from "viem";
import type { OpsContext } from "../context.ts";

export type Pool = typeof v4Pools.$inferSelect;
/** The pools that were made in some blocks, and the last one of these blocks. */
export interface Piece {
  readonly pools: readonly Pool[];
  readonly to: bigint;
}

/**
 * How many blocks a node is asked for at first, and at most. The strictest one that gives any events allows 2,000.
 * Others allow more, and the reader finds that out by itself.
 */
const RANGE = { startRange: 2_000n, maxRange: 50_000n };
/**
 * Several machines can share one address, and one that is behind answers as if nothing had happened in the blocks that it
 * doesn't have yet. So whoever talks about these newest blocks, about three hours of them, also has to show the last one.
 */
const NEWEST = 100_000n;
/** A node that needs longer than this for an answer is left alone until the next run. */
const PATIENCE_MS = 20_000;

/** One node of the second source. Each has limits of its own. */
export class Node {
  readonly host: string;
  requests = 0;
  /** Why it isn't asked any more in this run. */
  leftOut?: string;
  private head?: bigint;
  private readonly first: PublicClient;
  private readonly reader: LogReader;

  constructor(
    url: string,
    private readonly chain: OpsContext["chain"],
  ) {
    this.host = new URL(url).host;
    const client = (retryCount: number) => {
      const onFetchRequest = () => void this.requests++;
      return createPublicClient({ transport: http(url, { timeout: RPC_TIMEOUT_MS, retryCount, onFetchRequest }) });
    };
    this.first = client(2);
    // After an error, the reader decides by itself what to ask for next.
    this.reader = new LogReader([], { ...RANGE, sleep, clients: [client(0)] });
  }

  /** The pools from the block `from` on, as far as this node goes with one answer. */
  async read(from: bigint, to: bigint, signal: AbortSignal): Promise<Piece> {
    this.head ??= await this.open(from);
    // It says nothing about blocks that it doesn't have yet. That must not look as if there were no pools in them.
    if (from > this.head) throw new Error(`It ends at the block ${this.head}`);
    const query = { address: this.chain.uniswap.poolManager, events: poolManagerAbi };
    const last = to < this.head ? to : this.head;
    const isFinal = this.head - from < NEWEST;
    const { logs, to: end } = await this.reader.read(query, from, last, signal, { isFinal });
    return { pools: poolRows(logs, this.chain) as Pool[], to: end };
  }

  /** The newest block. Some nodes don't give events to everybody, and a single block is enough to hear why. */
  private async open(from: bigint): Promise<bigint> {
    const { chainId, uniswap } = this.chain;
    const [actual, head] = await Promise.all([this.first.getChainId(), this.first.getBlockNumber({ cacheTime: 0 })]);
    if (actual !== chainId) throw new Error(`It belongs to the network ${actual}`);
    if (from <= head) {
      await this.first.getLogs({
        address: uniswap.poolManager,
        events: poolManagerAbi,
        fromBlock: from,
        toBlock: from,
      });
    }
    return head;
  }
}

/** What one run may use. */
export interface Limits {
  readonly mostMs: number;
  readonly mostRequests: number;
}

/** The nodes of RPC_URLS_B. Not every one of them gives events, and each run finds out again which ones do. */
export class SecondSource {
  readonly nodes: readonly Node[];
  private readonly endsAt: number;

  constructor(
    private readonly context: OpsContext,
    private readonly limits: Limits,
  ) {
    const { chain, env } = context;
    this.nodes = (env.RPC_URLS_B ?? []).map((url) => new Node(url, chain));
    this.endsAt = Date.now() + limits.mostMs;
  }

  get requests(): number {
    return this.nodes.reduce((sum, { requests }) => sum + requests, 0);
  }
  /** Whether this run has used all that it may. */
  get isOver(): boolean {
    return Date.now() >= this.endsAt || this.requests >= this.limits.mostRequests;
  }

  /** Null if the run is over, or if this node is left out. */
  async ask(node: Node, from: bigint, to: bigint): Promise<Piece | null> {
    const { signal } = this.context.life;
    const left = this.endsAt - Date.now();
    if (node.leftOut || left <= 0 || this.isOver) return null;
    const patience = AbortSignal.timeout(Math.min(PATIENCE_MS, left));
    try {
      return await node.read(from, to, AbortSignal.any([signal, patience]));
    } catch (error) {
      signal.throwIfAborted();
      // If the time is over, that says nothing about the node.
      if (!this.isOver) this.leaveOut(node, reasonOf(error), from);
      return null;
    }
  }

  leaveOut(node: Node, reason: string, from: bigint): void {
    node.leftOut = reason;
    const { host } = node;
    this.context.log.warn({ node: host, reason, from }, "a node of the second source can't say which pools there are");
  }
}

/** The address of a node can hold a key, and errors repeat it. */
function reasonOf(error: unknown): string {
  if (error instanceof BaseError) return scrub(error.details || error.shortMessage).slice(0, 200);
  return error instanceof Error ? scrub(error.message).slice(0, 200) : "unknown";
}
