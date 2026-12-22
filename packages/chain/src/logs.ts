import type { Address } from "@kireal/engine";
import {
  type AbiEvent,
  createPublicClient,
  type GetLogsReturnType,
  HttpRequestError,
  type PublicClient,
  RpcRequestError,
  TimeoutError,
} from "viem";
import { httpTransport } from "./clients.ts";

export interface LogQuery<E extends readonly AbiEvent[] = readonly AbiEvent[]> {
  readonly address: Address;
  readonly events: E;
}
/** Logs with decoded arguments. Logs that don't fit their event's ABI never get this far. */
export type Logs<E extends readonly AbiEvent[]> = GetLogsReturnType<undefined, E, true>;

export interface LogReaderOptions {
  readonly startRange?: bigint;
  readonly maxRange?: bigint;
  readonly now?: () => number;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** For tests. */
  readonly clients?: readonly Pick<PublicClient, "getLogs">[];
}

interface Endpoint {
  readonly client: Pick<PublicClient, "getLogs">;
  /** How many blocks to ask for next. */
  range: bigint;
  /** The largest range worth trying. It drops when the endpoint refuses, and slowly recovers. */
  ceiling: bigint;
  successes: number;
  failures: number;
  restUntil: number;
}

const LIGHT_MS = 1_500;
const LIGHT_LOGS = 5_000;
/** An endpoint that rests for longer than this gives way to the next one. */
const PATIENCE_MS = 5_000;

/** Whether the endpoint is busy or broken. Anything else is about the request itself, and means "too much at once". */
export function isEndpointTrouble(error: unknown): boolean {
  for (let e = error; e instanceof Error; e = e.cause) {
    if (e instanceof HttpRequestError) return e.status !== 413 && e.status !== 400;
    if (e instanceof RpcRequestError) {
      return e.code === 429 || e.code === -32_603 || /too many requests|rate.?limit|capacity/i.test(e.details);
    }
    // An endpoint that needs longer than the limit gets a smaller range.
    if (e instanceof TimeoutError) return false;
  }
  return true;
}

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
      successes: 0,
      failures: 0,
      restUntil: 0,
    }));
  }

  /** Reads from `from` up to at most `to`, and says how far it got. */
  async read<const E extends readonly AbiEvent[]>(
    query: LogQuery<E>,
    from: bigint,
    to: bigint,
    signal: AbortSignal,
  ): Promise<{ logs: Logs<E>; to: bigint }> {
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
      const started = this.now();
      try {
        const logs = (await endpoint.client.getLogs({
          address: query.address,
          events: query.events,
          fromBlock: from,
          toBlock: last,
          strict: true,
        })) as Logs<E>;
        const light = this.now() - started < LIGHT_MS && logs.length < LIGHT_LOGS;
        this.succeeded(endpoint, last - from + 1n, light);
        return { logs, to: last };
      } catch (error) {
        const asked = last - from + 1n;
        if (isEndpointTrouble(error) || asked === 1n) this.rest(endpoint);
        else {
          endpoint.range = asked / 2n;
          endpoint.ceiling = endpoint.range;
          endpoint.successes = 0;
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
    const soon = this.now() + PATIENCE_MS;
    const ready = this.endpoints.find((e) => e.restUntil <= soon);
    return ready ?? this.endpoints.reduce((a, b) => (b.restUntil < a.restUntil ? b : a));
  }
  private succeeded(endpoint: Endpoint, asked: bigint, light: boolean): void {
    endpoint.failures = 0;
    endpoint.successes++;
    if (endpoint.successes % 50 === 0 && endpoint.ceiling < this.maxRange) endpoint.ceiling *= 2n;
    if (light && asked === endpoint.range) {
      const next = endpoint.range * 2n;
      const limit = endpoint.ceiling < this.maxRange ? endpoint.ceiling : this.maxRange;
      endpoint.range = next < limit ? next : limit;
    }
  }
  private rest(endpoint: Endpoint): void {
    endpoint.failures++;
    endpoint.restUntil = this.now() + Math.min(60_000, 500 * 2 ** endpoint.failures);
  }
}
