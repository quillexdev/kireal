import {
  type BlockRef,
  buildSnapshot,
  type ChainConfig,
  type CheckResult,
  checkAgainstQuoter,
  isNodeTrouble,
  type KnownLocks,
  newV4Pools,
  type QuoteAsset,
  RequestBudget,
  readBlock,
  type SnapshotMeta,
  type V4Pool,
} from "@kireal/chain";
import {
  type Address,
  type Hex,
  isApiCode,
  KirealError,
  keccak256,
  parseResult,
  parseSnapshot,
  type ReportData,
  type Snapshot,
} from "@kireal/engine";
import { toJson } from "@kireal/service-shared/json";
import type { Log } from "@kireal/service-shared/log";
import type { ReportMeta } from "@kireal/service-shared/report";
import { BlockNotFoundError, type PublicClient } from "viem";
import { type Engine, type EngineAnswer, EngineTimeout } from "./engine-a.ts";

export interface ReportRequest {
  readonly token: Address;
  readonly quote: QuoteAsset;
}
export type Stage = "reading" | "computing" | "checking";
/** What was found out about a token before the report, up to a block. */
export interface Known {
  readonly v4Pools: readonly V4Pool[];
  readonly locks: KnownLocks | null;
  /** The last block in which the index has looked for v4 pools. Null if it hasn't started. */
  readonly indexedTo: bigint | null;
  /** How much of the chain it had searched by then. */
  readonly percent: number;
}
export interface PipelineOptions {
  readonly chain: ChainConfig;
  readonly a: PublicClient;
  /** Null if there is no second source. Reports then say that they come from one. */
  readonly b: PublicClient | null;
  readonly known: (request: ReportRequest, block: bigint) => Promise<Known>;
  readonly engines: { readonly a: Engine; readonly b: Engine };
  readonly versions: ReportMeta["engines"];
  readonly log: Log;
  readonly attemptMs?: number;
}
export interface FinishedReport {
  readonly hash: Hex;
  readonly snapshotFile: Uint8Array;
  readonly resultFile: Uint8Array;
  readonly snapshot: Snapshot;
  readonly data: ReportData;
  readonly check: CheckResult;
  readonly meta: ReportMeta;
}

/** Two engines, two answers. The snapshot is kept, because it's all that is needed to find the bug. */
export class EnginesDisagree extends KirealError {
  constructor(
    readonly snapshotFile: Uint8Array,
    a: string,
    b: string,
  ) {
    // A broken engine can write anything, and Postgres doesn't store every character.
    const clean = (text: string) => text.replaceAll("\0", "").toWellFormed();
    super("ENGINES_DISAGREE", { a: clean(a), b: clean(b) });
  }
}

const ATTEMPT_MS = 30_000;
/** How much longer than the first source the second one may take (docs/06 section 4). */
const CATCH_UP_MS = 5_000;
/** Blocks that the main source searches for new pools in one request. */
const MAX_GAP = 100_000n;
/** Problems that may be gone at the next block. Everything else is a fact about the token, or a bug. */
const PASSING = new Set(["SOURCES_DISAGREE", "REPORT_TIMEOUT", "UPSTREAM_UNAVAILABLE"]);

/** Makes one report. If the network gets in the way, it starts over once, at a new block. */
export async function makeReport(
  options: PipelineOptions,
  request: ReportRequest,
  onStage: (stage: Stage, block: bigint | null) => void = () => {},
): Promise<FinishedReport> {
  const once = async () => {
    let over = false;
    const report = (stage: Stage, block: bigint | null) => {
      if (!over) onStage(stage, block);
    };
    try {
      return await within(options.attemptMs ?? ATTEMPT_MS, (budget) => attempt(options, request, budget, report));
    } finally {
      over = true;
    }
  };
  try {
    return await once();
  } catch (error) {
    const known = explain(error);
    if (!PASSING.has(known.code)) throw known;
    options.log.warn({ err: error, ...request }, "trying again at a new block");
    return await once().catch((again) => {
      throw explain(again);
    });
  }
}

/** Every failure gets a code that the API can show. */
function explain(error: unknown): KirealError {
  if (error instanceof KirealError) {
    if (isApiCode(error.code)) return error;
    // Only a token with an absurd supply gets this far: the snapshot itself is well formed.
    return new KirealError(
      error.code === "OVERFLOW" ? "BAD_SUPPLY" : "INTERNAL",
      { engine: error.code },
      { cause: error },
    );
  }
  if (error instanceof EngineTimeout) return new KirealError("REPORT_TIMEOUT", {}, { cause: error });
  return new KirealError(isNodeTrouble(error) ? "UPSTREAM_UNAVAILABLE" : "INTERNAL", {}, { cause: error });
}

async function within<T>(ms: number, work: (budget: RequestBudget) => Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new KirealError("REPORT_TIMEOUT")), ms);
  });
  try {
    // Requests that are still running end by themselves, and the budget doesn't allow new ones after the deadline.
    return await Promise.race([work(new RequestBudget(400, Date.now() + ms)), limit]);
  } finally {
    clearTimeout(timer);
  }
}

type Built = { readonly bytes: Uint8Array; readonly meta: SnapshotMeta };

async function attempt(
  { chain, a, b, known, engines, versions, log }: PipelineOptions,
  request: ReportRequest,
  budget: RequestBudget,
  onStage: (stage: Stage, block: bigint | null) => void,
): Promise<FinishedReport> {
  const started = performance.now();
  onStage("reading", null);
  budget.spend();
  const block = await readBlock(a, "latest");
  onStage("reading", block.number);
  const { locks, ...found } = await known(request, block.number);
  const { v4Pools, percent } = await withNewest(found);
  const build = async (client: PublicClient, budget: RequestBudget) => {
    const wanted = { ...request, block: block.number, config: chain, v4Pools, locks, budget };
    const built = await buildSnapshot(client, wanted);
    // A source can be several nodes, and the one that answers now may have another block at this height.
    if (built.blockHash !== block.hash) throw new KirealError("SOURCES_DISAGREE", { block: String(block.number) });
    return built;
  };
  const reading = outcome(build(a, budget));
  const [first, second] = await Promise.all([reading, b ? confirmInTime(b, block, build, budget, reading) : null]);
  if (b && second === null) log.warn({ ...request, block: block.number }, "the second source has no answer");
  if (second !== null && !sameOutcome(first, second)) {
    throw new KirealError("SOURCES_DISAGREE", { block: String(block.number), a: brief(first), b: brief(second) });
  }
  if (first instanceof KirealError) {
    // There may be a pool that nobody has looked for yet.
    if (first.code !== "NO_POOLS" || percent === 100) throw first;
    throw new KirealError("NO_POOLS", { ...first.detail, indexPercent: percent });
  }
  const read = performance.now();

  onStage("computing", block.number);
  const { bytes, meta } = first;
  const resultFile = await compute(engines, bytes);
  const snapshot = parseSnapshot(bytes);
  const data = parseResult(resultFile);
  const computed = performance.now();

  onStage("checking", block.number);
  const ask = async (client: PublicClient) => {
    const options = { contracts: chain.uniswap, v4Pools: meta.v4Pools, budget };
    const check = await checkAgainstQuoter(client, snapshot, data, options);
    // The quoters only got the block's number. Another block at this height would look like a difference.
    if (check.status === "differs") {
      budget.spend();
      const { hash } = await readBlock(client, block.number);
      if (hash !== block.hash) throw new KirealError("SOURCES_DISAGREE", { block: String(block.number) });
    }
    return check;
  };
  let check = await ask(a);
  // Nodes drop old state after a while. The other source had this block a moment ago.
  if (b && second !== null && check.status === "unavailable") check = await ask(b);
  const checked = performance.now();

  return {
    hash: keccak256(resultFile),
    snapshotFile: bytes,
    resultFile,
    snapshot,
    data,
    check,
    meta: {
      ...meta,
      decimals: snapshot.token.decimals,
      v4Pools: [...meta.v4Pools],
      skipped: [...meta.skipped],
      v2: meta.v2 && { pair: meta.v2.pair, reserve: String(meta.v2.reserve) },
      blockHash: block.hash,
      sources: second === null ? 1 : 2,
      indexPercent: percent,
      engines: versions,
      requests: budget.used,
      ms: {
        reading: Math.round(read - started),
        computing: Math.round(computed - read),
        checking: Math.round(checked - computed),
        total: Math.round(checked - started),
      },
    },
  };

  /** The index is always a few blocks behind, so pools from the last seconds come straight from the chain. */
  async function withNewest({ v4Pools, indexedTo, percent }: Omit<Known, "locks">) {
    const missing = indexedTo === null ? null : block.number - indexedTo;
    if (indexedTo === null || missing === null || missing <= 0n || missing > MAX_GAP) return { v4Pools, percent };
    budget.spend();
    try {
      const newest = await newV4Pools(a, chain, request.token, request.quote, indexedTo + 1n, block.number);
      const old = new Set(v4Pools.map(({ id }) => id));
      return { v4Pools: [...v4Pools, ...newest.filter(({ id }) => !old.has(id))], percent: 100 };
    } catch (err) {
      // The report then says that pools may be missing.
      log.warn({ err, ...request, block: block.number }, "couldn't look for the newest v4 pools");
      return { v4Pools, percent: Math.min(percent, 99) };
    }
  }
}

/** Limits stop everything. Any other known problem is something that both sources have to see. */
async function outcome(work: Promise<Built>): Promise<Built | KirealError> {
  try {
    return await work;
  } catch (error) {
    const limit = error instanceof KirealError && (error.code === "TOO_MANY_CALLS" || error.code === "REPORT_TIMEOUT");
    if (error instanceof KirealError && !limit) return error;
    throw error;
  }
}

type Build = (client: PublicClient, budget: RequestBudget) => Promise<Built>;

/** What the second source says. Null if it has no answer a few seconds after the first one had its own. */
async function confirmInTime(
  client: PublicClient,
  block: BlockRef,
  build: Build,
  whole: RequestBudget,
  first: Promise<unknown>,
): Promise<Built | KirealError | null> {
  const budget = whole.part();
  const tooLate = first.then(
    () =>
      new Promise<null>((resolve) => {
        const end = () => {
          budget.close();
          resolve(null);
        };
        setTimeout(end, CATCH_UP_MS).unref();
      }),
  );
  return Promise.race([confirm(client, block, build, budget), tooLate]);
}

/** Reads the same block from the second source. Null means that it doesn't have the block, or doesn't answer. */
async function confirm(
  client: PublicClient,
  block: BlockRef,
  build: Build,
  budget: RequestBudget,
): Promise<Built | KirealError | null> {
  try {
    const seen = await waitForBlock(client, block.number, budget);
    if (seen === null) return null;
    // One of the two is on a branch that the network has given up.
    if (seen.hash !== block.hash) throw new KirealError("SOURCES_DISAGREE", { block: String(block.number) });
    return await outcome(build(client, budget));
  } catch (error) {
    if (isNodeTrouble(error) || error instanceof BlockNotFoundError) return null;
    throw error;
  }
}

async function waitForBlock(client: PublicClient, number: bigint, budget: RequestBudget): Promise<BlockRef | null> {
  const deadline = Date.now() + CATCH_UP_MS;
  for (;;) {
    budget.spend();
    try {
      return await readBlock(client, number);
    } catch (error) {
      if (!isNodeTrouble(error) && !(error instanceof BlockNotFoundError)) throw error;
    }
    if (Date.now() > deadline) return null;
    await new Promise((done) => setTimeout(done, 400));
  }
}

function sameOutcome(a: Built | KirealError, b: Built | KirealError): boolean {
  if (a instanceof KirealError || b instanceof KirealError) {
    return a instanceof KirealError && b instanceof KirealError && a.code === b.code;
  }
  return Buffer.compare(a.bytes, b.bytes) === 0 && toJson(a.meta) === toJson(b.meta);
}
const brief = (of: Built | KirealError) => (of instanceof KirealError ? of.code : keccak256(of.bytes));

/** Runs both engines. Only a result that both of them give, byte for byte, goes on. */
async function compute(engines: PipelineOptions["engines"], snapshot: Uint8Array): Promise<Uint8Array> {
  const run = async (engine: Engine): Promise<EngineAnswer | Error> => {
    try {
      return await engine(snapshot);
    } catch (error) {
      if (error instanceof EngineTimeout) throw error;
      return error instanceof Error ? error : new Error(String(error));
    }
  };
  const [a, b] = await Promise.all([run(engines.a), run(engines.b)]);
  const say = (answer: EngineAnswer | Error) => {
    if (answer instanceof Error) return answer.message.slice(0, 200);
    return "result" in answer ? keccak256(answer.result) : answer.code;
  };
  if (a instanceof Error || b instanceof Error || say(a) !== say(b))
    throw new EnginesDisagree(snapshot, say(a), say(b));
  if ("result" in a) return a.result;
  throw new KirealError(a.code as KirealError["code"]);
}
