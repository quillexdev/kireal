import type { Address } from "@kireal/engine";
import {
  type AbiEvent,
  createPublicClient,
  type GetLogsParameters,
  type GetLogsReturnType,
  HttpRequestError,
  type PublicClient,
  ResponseBodyTooLargeError,
  RpcRequestError,
  TimeoutError,
} from "viem";
import { httpTransport } from "./clients.ts";

export interface LogQuery<E extends readonly AbiEvent[] = readonly AbiEvent[]> {
  readonly address: Address;
  readonly events: E;
  /** Values that the indexed arguments must have. Only for a query with one event. */
  readonly args?: Readonly<Record<string, Address | readonly Address[]>>;
}
/** Logs with decoded arguments. Logs that don't fit their event's ABI never get this far. */
export type Logs<E extends readonly AbiEvent[]> = GetLogsReturnType<undefined, E, true>;

export interface LogReaderOptions {
  readonly startRange?: bigint;
  readonly maxRange?: bigint;
  readonly now?: () => number;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** To count the requests, or to have somebody else answer them. */
  readonly clients?: readonly Client[];
}

type Client = Pick<PublicClient, "getLogs" | "getBlock">;
interface Endpoint {
  readonly client: Client;
  /** How many blocks to ask for next. */
  range: bigint;
  /** The largest range worth trying. It drops when the endpoint refuses, and is raised again after a while. */
  ceiling: bigint;
  /** Whether the ceiling was raised and no answer has confirmed it yet. */
  raised: boolean;
  /** Answers since the ceiling last moved. */
  answers: number;
  /** How many answers it takes before the ceiling is raised. It doubles when that was in vain. */
  patience: number;
  failures: number;
  restUntil: number;
}

const LIGHT_MS = 1_500;
const LIGHT_LOGS = 5_000;
/** Some endpoints limit the number of blocks, others the number of logs. The first limit never moves, the second does. */
const PATIENCE = { least: 4, most: 64 };
/** An endpoint that rests for longer than this gives way to the next one. */
const LONG_REST_MS = 5_000;
/** How long the others are asked instead of an endpoint that has left something out. */
const DISTRUST_MS = 60_000;

/** Whether the endpoint is busy or broken. Anything else is about the request itself, and means "too much at once". */
export function isEndpointTrouble(error: unknown): boolean {
  for (let e = error; e instanceof Error; e = e.cause) {
    if (e instanceof HttpRequestError) return e.status !== 413 && e.status !== 400;
    if (e instanceof RpcRequestError) {
      return e.code === 429 || e.code === -32_603 || /too many requests|rate.?limit|capacity/i.test(e.details);
    }
    // An endpoint that needs too long gets a smaller range, and so does one whose answer is too large for the client.
    if (e instanceof TimeoutError || e instanceof ResponseBodyTooLargeError) return false;
  }
  return true;
}

const min = (a: bigint, b: bigint) => (a < b ? a : b);

/** An endpoint that can't say it now counts as one without the block. */
const hasBlock = (client: Client, blockNumber: bigint): Promise<boolean> =>
  client.getBlock({ blockNumber }).then(
    () => true,
    () => false,
  );

/**
 * Reads logs in block ranges that adapt to each endpoint: twice as many blocks after a light answer, half as many after
 * a refusal. Endpoints differ by a factor of ten thousand, and some limit the size of the answer instead of the range.
 */
export class LogReader {
  private readonly endpoints: Endpoint[];
  private readonly maxRange: bigint;
  private readonly now: () => number;
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;

  constructor(urls: readonly string[], options: LogReaderOptions = {}) {
    const { startRange = 10_000n, maxRange = 1_000_000n } = options;
    this.maxRange = maxRange;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
    // Errors decide the next range, so the transport must not repeat a call by itself.
    const clients = options.clients ?? urls.map((url) => createPublicClient({ transport: httpTransport(url, 0) }));
    if (clients.length === 0) throw new Error("A log reader needs at least one URL");
    this.endpoints = clients.map((client) => ({
      client,
      range: startRange,
      ceiling: maxRange,
      raised: false,
      answers: 0,
      patience: PATIENCE.least,
      failures: 0,
      restUntil: 0,
    }));
  }

  /**
   * Reads from `from` up to at most `to`, and says how far it got. Some endpoints answer for blocks that they don't have
   * yet as if nothing had happened there. So each one first has to show the last block that it's asked about, and
   * `isOld` saves this request where every node has had the blocks for long. Whoever finds out that events are missing
   * calls `distrust`, and then the others are asked for a while, if there are any.
   */
  async read<const E extends readonly AbiEvent[]>(
    query: LogQuery<E>,
    from: bigint,
    to: bigint,
    signal: AbortSignal,
    { isOld = false } = {},
  ): Promise<{ logs: Logs<E>; to: bigint; distrust: () => void }> {
    if (from > to) throw new RangeError(`There are no blocks from ${from} to ${to}`);
    for (;;) {
      signal.throwIfAborted();
      const endpoint = this.choose();
      const rest = endpoint.restUntil - this.now();
      if (rest > 0) {
        await this.sleep(rest, signal);
        continue;
      }
      const last = from + endpoint.range - 1n < to ? from + endpoint.range - 1n : to;
      // Before the events, because a node can get the block between the two questions.
      if (!isOld && !(await hasBlock(endpoint.client, last))) {
        this.rest(endpoint);
        continue;
      }
      const started = this.now();
      try {
        const { address, events, args } = query;
        const wanted = args ? { event: events[0], args } : { events };
        // viem's types can't express that either form is possible.
        const parameters = { address, ...wanted, fromBlock: from, toBlock: last, strict: true } as unknown;
        const logs = (await endpoint.client.getLogs(parameters as GetLogsParameters)) as unknown as Logs<E>;
        const light = this.now() - started < LIGHT_MS && logs.length < LIGHT_LOGS;
        this.succeeded(endpoint, last - from + 1n, light);
        const distrust = () => {
          if (this.endpoints.length > 1) endpoint.restUntil = this.now() + DISTRUST_MS;
        };
        return { logs, to: last, distrust };
      } catch (error) {
        const asked = last - from + 1n;
        if (isEndpointTrouble(error) || asked === 1n) this.rest(endpoint);
        else {
          if (endpoint.raised) endpoint.patience = Math.min(endpoint.patience * 2, PATIENCE.most);
          endpoint.range = asked / 2n;
          endpoint.ceiling = endpoint.range;
          endpoint.raised = false;
          endpoint.answers = 0;
        }
      }
    }
  }

  /** Reads the whole range, in as many calls as it takes. */
  async readAll<const E extends readonly AbiEvent[]>(
    query: LogQuery<E>,
    from: bigint,
    to: bigint,
    signal: AbortSignal,
  ): Promise<Logs<E>> {
    const all: Logs<E>[number][] = [];
    for (let next = from; next <= to; ) {
      const part = await this.read(query, next, to, signal);
      all.push(...part.logs);
      next = part.to + 1n;
    }
    return all as unknown as Logs<E>;
  }

  /** The first endpoint that is ready soon. If none is, the one that is ready first. */
  private choose(): Endpoint {
    const soon = this.now() + LONG_REST_MS;
    const ready = this.endpoints.find((e) => e.restUntil <= soon);
    return ready ?? this.endpoints.reduce((a, b) => (b.restUntil < a.restUntil ? b : a));
  }
  private succeeded(endpoint: Endpoint, asked: bigint, light: boolean): void {
    endpoint.failures = 0;
    endpoint.answers++;
    if (endpoint.raised && asked > endpoint.ceiling / 2n) {
      // The limit has moved, so look for the next one soon.
      endpoint.raised = false;
      endpoint.patience = PATIENCE.least;
    }
    if (!endpoint.raised && endpoint.answers >= endpoint.patience && endpoint.ceiling < this.maxRange) {
      endpoint.ceiling = min(endpoint.ceiling * 2n, this.maxRange);
      endpoint.raised = true;
      endpoint.answers = 0;
    }
    if (light && asked === endpoint.range) endpoint.range = min(endpoint.range * 2n, endpoint.ceiling);
  }
  private rest(endpoint: Endpoint): void {
    endpoint.failures++;
    endpoint.restUntil = this.now() + Math.min(60_000, 500 * 2 ** endpoint.failures);
  }
}
