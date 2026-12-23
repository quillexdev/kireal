import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import {
  createRpc,
  DEAD,
  ETH,
  erc20Abi,
  limitedCallAbi,
  MULTICALL3,
  multicallAbi,
  poolManagerAbi,
  poolStorageAbi,
  type QuoteAsset,
  type UniswapContracts,
  type V4Pool,
  v2FactoryAbi,
  v2PairAbi,
  v3FactoryAbi,
  v3PoolAbi,
  v3QuoterAbi,
  v4QuoterAbi,
} from "@kireal/chain";
import { contract, type FakeContract, nodeError, Revert } from "@kireal/chain/testing";
import {
  type Address,
  computeReport,
  decodeAscii,
  encodeAscii,
  type Hex,
  KirealError,
  type PoolState,
  parseSnapshot,
  sell,
} from "@kireal/engine";
import { locksAbi } from "@kireal/engine/abi";
import type { Log } from "@kireal/service-shared/log";
import { reportMeta } from "@kireal/service-shared/report";
import {
  concat,
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionResult,
  hexToBigInt,
  keccak256,
  type PublicClient,
  type RpcRequestError,
  toHex,
} from "viem";
import { afterAll, describe, expect, it, vi } from "vitest";
import { type Engine, EngineTimeout } from "./engine-a.ts";
import { EnginesDisagree, makeReport, type PipelineOptions, type ReportRequest } from "./pipeline.ts";

// The sources in these tests have the contents of the vector S2 at every block. So the report at its block is known
// from the specification, byte for byte, and the ones at other blocks differ from it only in the block's number.
const vector = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../../../engine/vectors/${name}`, import.meta.url)));
const S2 = vector("S2.snapshot");
const S2_HASH = "0x2c2454b24a1924e6f8f9135067e72e37cde893f0d5f3d4846a719c8fedc84288";
const world = parseSnapshot(S2);
const TOKEN = world.token.address;
const [v3, v4] = world.pools as [PoolState, PoolState];
const [burned, pooled, locked] = world.excluded.map(({ amount }) => amount) as [bigint, bigint, bigint];
const LOCKS = world.excluded[2]?.address as Address;
const FIRST = world.block;
/** Each question for the newest block gives one that is this much later. */
const BETWEEN = 100n;
const SECOND = FIRST + BETWEEN;
const fileAt = (block: bigint, change = (text: string) => text) =>
  encodeAscii(change(decodeAscii(S2).replace(`block,${FIRST},`, `block,${block},`)));

const a = (digit: string) => `0x${digit.repeat(40)}` as Address;
const PAIR = a("4");
/** How long the lock in S2 still vests, in seconds. */
const VESTING = 7_200;
const UNISWAP: UniswapContracts = {
  v2Factory: a("a"),
  v3Factory: a("b"),
  v3Quoter: a("c"),
  poolManager: a("9"),
  stateView: a("5"),
  v4Quoter: a("d"),
  multicall: a("6"),
  weth: a("e"),
  usdg: a("f"),
};
const KEY: V4Pool = { id: v4.id, currency0: ETH, currency1: TOKEN, fee: 10_000, tickSpacing: 200, hooks: ETH };

/** The words of a pool's tick bitmap that aren't empty. */
function bitmap({ ticks, spacing }: PoolState): Map<number, bigint> {
  const words = new Map<number, bigint>();
  for (const { tick } of ticks) {
    const n = tick / spacing;
    const word = Math.floor(n / 256);
    words.set(word, (words.get(word) ?? 0n) | (1n << BigInt(n - 256 * word)));
  }
  return words;
}
const word = (value: bigint) => toHex(BigInt.asUintN(256, value), { size: 32 });
/** The slot in which Solidity keeps `mapping[key]`. */
const entry = (key: bigint, mapping: bigint) => BigInt(keccak256(concat([word(key), word(mapping)])));
/** What PoolManager has in its storage. */
const STORAGE = (() => {
  const at = entry(BigInt(v4.id), 6n);
  return new Map([
    [at, v4.sqrtPrice | (BigInt.asUintN(24, BigInt(v4.tick)) << 160n) | (v4.fee << 208n)],
    [at + 3n, v4.liquidity],
    ...v4.ticks.map(({ tick, net }) => [entry(BigInt(tick), at + 4n), BigInt.asUintN(128, net) << 128n] as const),
    ...[...bitmap(v4)].map(([n, flags]) => [entry(BigInt(n), at + 5n), flags] as const),
  ]);
})();

interface Question {
  readonly method: string;
  readonly block: bigint;
  /** Whether it goes through Uniswap's multicall, as the questions for the quoters do. */
  readonly quotes: boolean;
}

/** A node in memory. */
class Source {
  readonly questions: Question[] = [];
  /** Runs before each answer. It may wait, or throw what a node would answer. */
  before: (question: Question) => unknown = () => {};
  hashOf = (block: bigint): Hex => word(block);
  /** How much of the token is burned. */
  burned = (_block: bigint) => burned;
  decimals = 18;
  symbol = "S2";
  /** What the quoters say, when the engine computes `out`. */
  quote = (out: bigint) => out;
  /** The pools that PoolManager's events in these blocks tell of. */
  created = (_from: bigint, _to: bigint): readonly V4Pool[] => [];

  constructor(public head: bigint) {}

  readonly client: PublicClient = createPublicClient({
    cacheTime: 0,
    ccipRead: false,
    transport: custom({ request: ({ method, params }) => this.answer(method, params) }, { retryCount: 0 }),
  });
  /** The blocks that somebody asked for as the newest one. */
  readonly latest: bigint[] = [];

  async answer(method: string, params: readonly unknown[]): Promise<unknown> {
    if (method === "eth_getLogs") return this.logs(params[0] as { fromBlock: Hex; toBlock: Hex });
    const at = params[method === "eth_getBlockByNumber" ? 0 : 1] as Hex | "latest";
    if (at === "latest") {
      this.head += BETWEEN;
      this.latest.push(this.head);
    }
    const block = at === "latest" ? this.head : hexToBigInt(at);
    const [{ to, data }] = (method === "eth_call" ? params : [{}]) as [{ to?: Address; data: Hex }];
    const question = { method, block, quotes: to === UNISWAP.multicall };
    this.questions.push(question);
    await this.before(question);
    if (method === "eth_getBlockByNumber") {
      if (block > this.head) return null;
      const header = { number: toHex(block), hash: this.hashOf(block), timestamp: toHex(world.timestamp) };
      return { ...header, transactions: [], difficulty: "0x0", gasLimit: "0x0", gasUsed: "0x0", size: "0x0" };
    }
    if (method === "eth_getCode") return params[0] === TOKEN ? "0x01" : "0x";
    const contracts = this.contracts(block);
    const run = (place: Address, input: Hex) => {
      try {
        return { success: true, returnData: contracts[place.toLowerCase() as Address]?.(input) ?? "0x" };
      } catch (error) {
        if (error instanceof Revert) return { success: false, returnData: error.data };
        throw error;
      }
    };
    if (to === MULTICALL3) {
      const [calls] = decodeFunctionData({ abi: multicallAbi, data }).args;
      const result = calls.map(({ target, callData }) => run(target, callData));
      return encodeFunctionResult({ abi: multicallAbi, functionName: "aggregate3", result });
    }
    if (to === UNISWAP.multicall) {
      const [calls] = decodeFunctionData({ abi: limitedCallAbi, data }).args;
      const results = calls.map(({ target, callData }) => ({ ...run(target, callData), gasUsed: 100_000n }));
      return encodeFunctionResult({ abi: limitedCallAbi, functionName: "multicall", result: [block, results] });
    }
    throw new Error(`Nobody answers ${method} to ${to}`);
  }

  private async logs({ fromBlock, toBlock }: { fromBlock: Hex; toBlock: Hex }): Promise<unknown> {
    const [from, block] = [hexToBigInt(fromBlock), hexToBigInt(toBlock)];
    const question = { method: "eth_getLogs", block, quotes: false };
    this.questions.push(question);
    await this.before(question);
    const [event] = poolManagerAbi;
    return this.created(from, block).map(({ id, currency0, currency1, fee, tickSpacing, hooks }) => ({
      address: UNISWAP.poolManager,
      topics: encodeEventTopics({ abi: [event], args: { id, currency0, currency1 } }),
      data: encodeAbiParameters(
        event.inputs.filter((input) => !("indexed" in input && input.indexed)),
        [fee, tickSpacing, hooks, 1n << 96n, 0],
      ),
      blockNumber: toBlock,
      blockHash: this.hashOf(block),
      transactionHash: word(1n),
      transactionIndex: "0x0",
      logIndex: "0x0",
      removed: false,
    }));
  }

  private contracts(block: bigint): Readonly<Record<Address, FakeContract>> {
    const balances: Readonly<Record<Address, bigint>> = {
      [DEAD]: this.burned(block),
      [v3.id]: pooled,
      [LOCKS]: locked,
    };
    const { timestamp, supply } = world;
    const words = bitmap(v3);
    const is = (one: Address, other: string) => one === other.toLowerCase();
    return {
      [TOKEN]: contract(erc20Abi, {
        symbol: () => this.symbol,
        name: () => "Second vector",
        decimals: () => this.decimals,
        totalSupply: () => supply,
        balanceOf: (account: Address) => balances[account.toLowerCase() as Address] ?? 0n,
      }),
      [LOCKS]: contract(locksAbi, {
        lockCount: () => 1n,
        lockedOf: () => locked,
        getLock: () => ({
          token: TOKEN,
          beneficiary: PAIR,
          creator: PAIR,
          start: timestamp,
          cliff: timestamp + 3_600n,
          duration: BigInt(VESTING),
          transferable: false,
          total: locked,
          released: 0n,
        }),
      }),
      [UNISWAP.v2Factory as Address]: contract(v2FactoryAbi, {
        getPair: (_: Address, other: Address) => (is(UNISWAP.weth, other) ? PAIR : ETH),
      }),
      [PAIR]: contract(v2PairAbi, { getReserves: () => [7n, 5n, 0] }),
      [UNISWAP.v3Factory]: contract(v3FactoryAbi, {
        feeAmountTickSpacing: (fee: number) => (fee === Number(v3.fee) ? v3.spacing : 0),
        getPool: (_: Address, other: Address, fee: number) =>
          is(UNISWAP.weth, other) && fee === Number(v3.fee) ? v3.id : ETH,
      }),
      [v3.id]: contract(v3PoolAbi, {
        slot0: () => [v3.sqrtPrice, v3.tick, 0, 0, 0, 0, true],
        liquidity: () => v3.liquidity,
        tickBitmap: (n: number) => words.get(n) ?? 0n,
        ticks: (at: number) => [0n, v3.ticks.find(({ tick }) => tick === at)?.net ?? 0n, 0n, 0n, 0n, 0n, 0, true],
      }),
      [UNISWAP.poolManager]: contract(poolStorageAbi, {
        extsload: (slots: readonly Hex[]) => slots.map((slot) => word(STORAGE.get(BigInt(slot)) ?? 0n)),
      }),
      [UNISWAP.v3Quoter]: contract(v3QuoterAbi, {
        quoteExactInputSingle: ({ amountIn }: { amountIn: bigint }) => [this.quote(sell(v3, amountIn).out), 0n, 0, 0n],
      }),
      [UNISWAP.v4Quoter]: contract(v4QuoterAbi, {
        quoteExactInputSingle: ({ exactAmount }: { exactAmount: bigint }) => [
          this.quote(sell(v4, exactAmount).out),
          0n,
        ],
      }),
    };
  }
}

const servers: ReturnType<typeof createServer>[] = [];
afterAll(() => {
  for (const server of servers) {
    server.close();
    server.closeAllConnections();
  }
});
/** Puts a source behind HTTP, where the real ones are. */
async function serve(source: Source): Promise<string> {
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    const { id, method, params } = JSON.parse(body);
    const reply = await source.answer(method, params).then(
      (result) => ({ result }),
      ({ code, details }: RpcRequestError) => ({ error: { code, message: details } }),
    );
    response
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id, ...reply }));
  });
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const compute: Engine = async (snapshot) => ({ result: computeReport(snapshot).result });
const never = () => new Promise<never>(() => {});

/** What the indexer knows, except for the pools and how far it got. */
const INDEXED = { locks: { contract: LOCKS, ids: [1n], next: 2n }, percent: 97 };

/** Two sources that agree, two engines that agree, and everything that a report says on its way. */
function setup(changes: Partial<PipelineOptions> = {}) {
  const [first, second] = [new Source(FIRST - BETWEEN), new Source(FIRST + 1_000n)];
  const engines = { a: vi.fn(compute), b: vi.fn(compute) };
  const known = vi.fn<PipelineOptions["known"]>(async ({ quote }, block) => ({
    ...INDEXED,
    v4Pools: quote === "ETH" ? [KEY] : [],
    indexedTo: block,
  }));
  const warnings: unknown[] = [];
  const stages: string[] = [];
  const options: PipelineOptions = {
    chain: { chainId: Number(world.chainId), uniswap: UNISWAP, poolManagerBlock: 1n },
    a: first.client,
    b: second.client,
    known,
    engines,
    versions: { a: "1.0.0", b: "1.0.1", level: "rust" },
    log: { warn: (_: unknown, message: string) => warnings.push(message) } as unknown as Log,
    ...changes,
  };
  const make = (quote: QuoteAsset = "ETH") => {
    const request: ReportRequest = { token: TOKEN, quote };
    return makeReport(options, request, (stage, block) => stages.push(block === null ? stage : `${stage} ${block}`));
  };
  return { a: first, b: second, engines, known, warnings, stages, make };
}
/** Why there is no report. */
async function failure(work: Promise<unknown>): Promise<KirealError> {
  const error = await work.then(
    () => new Error("There is a report"),
    (reason) => reason,
  );
  if (error instanceof KirealError) return error;
  throw error;
}
const AGAIN = "trying again at a new block";
const ALONE = "the second source has no answer";

describe.concurrent("a report", () => {
  it("has exactly what both sources say about one block, and what both engines make of it", async () => {
    const { a, b, known, warnings, stages, make } = setup();
    const report = await make();
    expect(report.hash).toBe(S2_HASH);
    expect(decodeAscii(report.snapshotFile)).toBe(decodeAscii(S2));
    expect(decodeAscii(report.resultFile)).toBe(decodeAscii(vector("S2.result")));
    expect(stages).toEqual(["reading", `reading ${FIRST}`, `computing ${FIRST}`, `checking ${FIRST}`]);

    const legs = report.data.sizes.flatMap(({ bps, legs }) =>
      legs.map(({ pool, out }) => ({ bps, pool, quoted: out })),
    );
    expect(legs).toHaveLength(15);
    expect(report.check).toEqual({
      status: "match",
      legs: legs.map((leg) => ({ ...leg, result: "match", reason: null })),
    });

    const { ms, ...meta } = reportMeta.parse(report.meta);
    expect(ms).toEqual(report.meta.ms);
    expect(meta).toEqual({
      symbol: "S2",
      name: "Second vector",
      decimals: 18,
      blockHash: a.hashOf(FIRST),
      sources: 2,
      v4Pools: [KEY],
      skipped: [],
      skippedCounts: {},
      v2: { pair: PAIR, reserve: "5" },
      lockedUntil: Number(world.timestamp) + VESTING,
      indexPercent: 97,
      engines: { a: "1.0.0", b: "1.0.1", level: "rust" },
      requests: a.questions.length + b.questions.length,
    });
    expect(known.mock.calls).toEqual([[{ token: TOKEN, quote: "ETH" }, FIRST]]);
    expect(new Set([...a.questions, ...b.questions].map(({ block }) => block))).toEqual(new Set([FIRST]));
    expect(warnings).toEqual([]);
  });

  it("comes from one source, and says so, where there is no second one", async () => {
    const { warnings, make } = setup({ b: null });
    const report = await make();
    expect(report).toMatchObject({ hash: S2_HASH, check: { status: "match" }, meta: { sources: 1 } });
    expect(warnings).toEqual([]);
  });

  it.each<[string, Source["before"], bigint]>([
    [
      "only gives errors",
      () => {
        throw nodeError(429, "Too Many Requests");
      },
      SECOND,
    ],
    [
      "breaks down in the middle",
      ({ method }) => {
        if (method === "eth_call") throw nodeError(-32_000, "missing trie node 12ab (path )");
      },
      SECOND,
    ],
    ["stopped at an older block", () => {}, FIRST - 1n],
  ])("comes from one source if the second one %s", async (_, before, head) => {
    const { b, warnings, stages, make } = setup();
    Object.assign(b, { before, head });
    const started = performance.now();
    const report = await make();
    expect(report).toMatchObject({ hash: S2_HASH, check: { status: "match" }, meta: { sources: 1 } });
    // docs/06 section 4 gives it five seconds to see the block.
    expect(performance.now() - started).toBeLessThan(8_000);
    expect(stages).toEqual(["reading", `reading ${FIRST}`, `computing ${FIRST}`, `checking ${FIRST}`]);
    expect(warnings).toEqual([ALONE]);
  });

  it.each<[string, Source["before"]]>([
    ["never answers", never],
    ["stops answering in the middle", ({ method }) => (method === "eth_call" ? never() : undefined)],
  ])("comes from one source if the second one %s", async (_, before) => {
    // Two servers that take every question and say nothing, behind the client that the reporter uses.
    const silent = new Source(SECOND);
    silent.before = before;
    const { make } = setup({ b: createRpc([await serve(silent), await serve(silent)]) });
    expect(await make()).toMatchObject({ hash: S2_HASH, check: { status: "match" }, meta: { sources: 1 } });
  });

  it("waits for a second source that is a few blocks late", async () => {
    const { a, b, warnings, make } = setup();
    b.head = FIRST - 3n;
    setTimeout(() => {
      b.head = FIRST;
    }, 1_500);
    expect(await make()).toMatchObject({ hash: S2_HASH, meta: { sources: 2 } });
    expect(a.latest).toEqual([FIRST]);
    expect(warnings).toEqual([]);
  });

  it("isn't made if the sources differ at two blocks, one after the other", async () => {
    const { a, b, engines, warnings, stages, make } = setup();
    b.burned = () => burned + 1n;
    const error = await failure(make());
    const other = fileAt(SECOND, (text) => text.replace(`burn,${burned}`, `burn,${burned + 1n}`));
    expect(error).toMatchObject({
      code: "SOURCES_DISAGREE",
      detail: { block: String(SECOND), a: keccak256(fileAt(SECOND)), b: keccak256(other) },
    });
    expect(a.latest).toEqual([FIRST, SECOND]);
    expect(stages).toEqual(["reading", `reading ${FIRST}`, "reading", `reading ${SECOND}`]);
    expect(warnings).toEqual([AGAIN]);
    expect(engines.a).not.toHaveBeenCalled();
    expect(engines.b).not.toHaveBeenCalled();
  });

  it("is made at the next block if the sources agree there", async () => {
    const { b, stages, make } = setup();
    b.burned = (block) => (block === FIRST ? burned + 1n : burned);
    const report = await make();
    const file = fileAt(SECOND);
    expect(decodeAscii(report.snapshotFile)).toBe(decodeAscii(file));
    expect(report.hash).toBe(keccak256(computeReport(file).result));
    expect(report).toMatchObject({ check: { status: "match" }, meta: { sources: 2, blockHash: word(SECOND) } });
    expect(stages).toEqual([
      "reading",
      `reading ${FIRST}`,
      "reading",
      `reading ${SECOND}`,
      `computing ${SECOND}`,
      `checking ${SECOND}`,
    ]);
  });

  it("starts over if the sources have different blocks at one height, and reads nothing from the other branch", async () => {
    const { b, warnings, make } = setup();
    b.hashOf = (block) => word(block === FIRST ? 1n : block);
    expect(await make()).toMatchObject({ snapshot: { block: SECOND }, meta: { sources: 2 } });
    expect(b.questions.filter(({ block }) => block === FIRST)).toHaveLength(1);
    expect(warnings).toEqual([AGAIN]);

    const always = setup();
    always.b.hashOf = () => word(1n);
    const error = await failure(always.make());
    expect(error).toMatchObject({ code: "SOURCES_DISAGREE", detail: { block: String(SECOND) } });
    expect(always.a.latest).toEqual([FIRST, SECOND]);
  });

  it("starts over if a source has replaced the block by the time it's read", async () => {
    for (const [which, changes] of [
      ["a", { b: null }],
      ["a", {}],
      ["b", {}],
    ] as const) {
      const sources = setup(changes);
      let answers = 0;
      sources[which].hashOf = (block) => word(block === FIRST && answers++ > 0 ? 1n : block);
      expect(await sources.make()).toMatchObject({ snapshot: { block: SECOND }, meta: { blockHash: word(SECOND) } });
      expect(sources.a.latest).toEqual([FIRST, SECOND]);
      expect(sources.warnings).toEqual([AGAIN]);
    }
    // One that does this every time gets no report, also if there is nobody else to compare it with.
    const { a, engines, make } = setup({ b: null });
    let answers = 0;
    a.hashOf = (block) => word(answers++ % 2 === 0 ? block : 1n);
    expect(await failure(make())).toMatchObject({ code: "SOURCES_DISAGREE", detail: { block: String(SECOND) } });
    expect(a.latest).toEqual([FIRST, SECOND]);
    expect(engines.a).not.toHaveBeenCalled();
  });

  it("isn't tried again if both sources see the same problem", async () => {
    const { a, stages, warnings, make } = setup();
    expect(await failure(make("USDG"))).toMatchObject({ code: "NO_POOLS", detail: { quote: "USDG", v2Pair: null } });
    expect(a.latest).toEqual([FIRST]);
    expect(stages).toEqual(["reading", `reading ${FIRST}`]);
    expect(warnings).toEqual([]);
    // Without a second source, the first one is enough to know it.
    expect(await failure(setup({ b: null }).make("USDG"))).toMatchObject({ code: "NO_POOLS" });
  });

  it("says how far the index is if there is no pool yet, because one may be missing", async () => {
    const known = async () => ({ ...INDEXED, v4Pools: [], indexedTo: null, percent: 40 });
    const { detail } = await failure(setup({ known }).make("USDG"));
    expect(detail).toMatchObject({ quote: "USDG", v2Pair: null, indexPercent: 40 });
    // The newest blocks were searched on the way, so nothing is missing.
    const nearly: PipelineOptions["known"] = async (_, block) => ({ ...INDEXED, v4Pools: [], indexedTo: block - 9n });
    const complete = await failure(setup({ known: nearly }).make("USDG"));
    expect(complete.detail).not.toHaveProperty("indexPercent");
  });

  it("takes a problem that only one source sees for a difference", async () => {
    for (const which of ["a", "b"] as const) {
      const sources = setup();
      sources[which].decimals = 255;
      const error = await failure(sources.make());
      const fine = keccak256(fileAt(SECOND));
      const detail = { block: String(SECOND), a: fine, b: fine, [which]: "BAD_DECIMALS" };
      expect(error).toMatchObject({ code: "SOURCES_DISAGREE", detail });
      expect(sources.a.latest).toEqual([FIRST, SECOND]);
    }
  });

  it("needs both sources to agree on what a page shows next to it, such as the token's symbol", async () => {
    const { a, b, engines, make } = setup();
    b.symbol = "USDG";
    expect((await failure(make())).code).toBe("SOURCES_DISAGREE");
    expect(a.latest).toEqual([FIRST, SECOND]);
    expect(engines.a).not.toHaveBeenCalled();
  });

  it("survives a contract that refuses at the second source only", async () => {
    const { b, make } = setup();
    // This node gives a call less gas than the others, but only until the next block.
    b.before = ({ method, block }) => {
      if (method === "eth_call" && block === FIRST) throw nodeError(-32_000, "out of gas");
    };
    expect(await make()).toMatchObject({ check: { status: "match" } });
  });

  it("isn't made if the engines differ, and leaves the snapshot that shows it", async () => {
    const result = decodeAscii(vector("S2.result"));
    const wrong = encodeAscii(result.replace("face,6497412101884267907", "face,6497412101884267908"));
    const crash = `Engine B ended with SIGSEGV: ${"x".repeat(500)}`;
    for (const [answer, said] of [
      [async () => ({ result: wrong }), keccak256(wrong)],
      [async () => ({ code: "OVERFLOW" }), "OVERFLOW"],
      [
        async () => {
          throw new Error(crash);
        },
        crash.slice(0, 200),
      ],
    ] as const satisfies readonly (readonly [Engine, string])[]) {
      for (const which of ["a", "b"] as const) {
        const { a, engines, stages, make } = setup();
        engines[which].mockImplementation(answer);
        const error = await failure(make());
        expect(error).toBeInstanceOf(EnginesDisagree);
        expect(error.code).toBe("ENGINES_DISAGREE");
        expect(error.detail).toEqual({ a: S2_HASH, b: S2_HASH, [which]: said });
        expect(decodeAscii((error as EnginesDisagree).snapshotFile)).toBe(decodeAscii(S2));
        // It's a bug, and another block wouldn't make it go away.
        expect(a.latest).toEqual([FIRST]);
        expect(stages.at(-1)).toBe(`computing ${FIRST}`);
      }
    }
  });

  it("has a reason that the API can show if both engines refuse", async () => {
    for (const [engine, code] of [
      ["OVERFLOW", "BAD_SUPPLY"],
      ["BAD_LIQUIDITY", "INTERNAL"],
      ["NOTHING_SELLABLE", "NOTHING_SELLABLE"],
    ]) {
      const refuse: Engine = async () => ({ code: engine ?? "" });
      const { a, make } = setup({ engines: { a: refuse, b: refuse } });
      const error = await failure(make());
      expect(error.code).toBe(code);
      expect(error.detail).toEqual(code === engine ? {} : { engine });
      expect(a.latest).toEqual([FIRST]);
    }
  });

  it("is tried once more if an engine needs too long", async () => {
    for (const which of ["a", "b"] as const) {
      const late: Engine = async () => {
        throw new EngineTimeout(which, 10_000);
      };
      const once = setup();
      once.engines[which].mockImplementationOnce(late);
      expect(await once.make()).toMatchObject({ snapshot: { block: SECOND }, check: { status: "match" } });

      const twice = setup();
      twice.engines[which].mockImplementation(late);
      expect(await failure(twice.make())).toMatchObject({ code: "REPORT_TIMEOUT" });
      expect(twice.engines[which]).toHaveBeenCalledTimes(2);
      expect(twice.a.latest).toEqual([FIRST, SECOND]);
    }
  });

  it("is tried once more if the first source is in trouble", async () => {
    const trouble = (method: string) => (question: Question) => {
      if (question.method === method) throw nodeError(-32_000, "header not found");
    };
    for (const method of ["eth_getBlockByNumber", "eth_getCode", "eth_call"]) {
      const { a, engines, warnings, make } = setup();
      a.before = trouble(method);
      const error = await failure(make());
      expect(error.code).toBe("UPSTREAM_UNAVAILABLE");
      expect(error.cause).toBeInstanceOf(Error);
      expect(a.latest).toEqual([FIRST, SECOND]);
      expect(warnings).toEqual([AGAIN]);
      expect(engines.a).not.toHaveBeenCalled();
    }
    const { a, make } = setup();
    a.before = (question) => (question.block === FIRST ? trouble("eth_call")(question) : undefined);
    expect(await make()).toMatchObject({ snapshot: { block: SECOND }, meta: { sources: 2 } });
  });

  it("is tried once more if the first source doesn't have its own newest block any more", async () => {
    // Several machines can share one address, and the next one is a moment behind.
    const { a, warnings, make } = setup();
    const answer = a.answer.bind(a);
    a.answer = async (method, params) => (params[0] === toHex(FIRST) ? null : answer(method, params));
    expect(await make()).toMatchObject({ snapshot: { block: SECOND }, meta: { sources: 2 } });
    expect([a.latest, warnings]).toEqual([[FIRST, SECOND], [AGAIN]]);
  });

  it("is tried once more if a contract that always answers refuses", async () => {
    const outOfGas = (until: bigint) => (question: Question) => {
      if (question.method === "eth_call" && question.block <= until) throw nodeError(-32_000, "out of gas");
    };
    const { a, make } = setup();
    a.before = outOfGas(FIRST);
    expect(await make()).toMatchObject({ snapshot: { block: SECOND }, meta: { sources: 2 } });

    const always = setup({ b: null });
    always.a.before = outOfGas(SECOND);
    expect(await failure(always.make())).toMatchObject({ code: "UPSTREAM_UNAVAILABLE" });
    expect(always.a.latest).toEqual([FIRST, SECOND]);
  });

  it("isn't tried again after anything unexpected", async () => {
    const broken = new Error("the database is gone");
    const { a, warnings, make } = setup({ known: () => Promise.reject(broken) });
    const error = await failure(make());
    expect(error).toMatchObject({ code: "INTERNAL", detail: {}, cause: broken });
    expect(a.latest).toEqual([FIRST]);
    expect(warnings).toEqual([]);
  });

  it("is given up after two times the limit, and then asks the sources nothing more", async () => {
    const { a, b, warnings, make } = setup({ attemptMs: 1_000 });
    const held: (() => void)[] = [];
    a.before = ({ method }) => (method === "eth_call" ? new Promise<void>((done) => held.push(done)) : undefined);
    const started = performance.now();
    expect((await failure(make())).code).toBe("REPORT_TIMEOUT");
    const took = performance.now() - started;
    expect(took).toBeGreaterThan(1_900);
    expect(took).toBeLessThan(5_000);
    expect(a.latest).toEqual([FIRST, SECOND]);
    expect(warnings).toEqual([AGAIN]);

    const asked = [a, b].map(({ questions }) => questions.length);
    // The answers come after all, and nobody goes on with them.
    for (const release of held) release();
    await sleep(500);
    expect([a, b].map(({ questions }) => questions.length)).toEqual(asked);
  });

  it("says nothing more about an attempt that it has given up", async () => {
    const { a, engines, stages, make } = setup({ attemptMs: 2_000 });
    let finish = () => {};
    // The first attempt computes for too long. It ends while the second one reads.
    engines.a.mockImplementationOnce(async (snapshot) => {
      await new Promise<void>((done) => {
        finish = done;
      });
      return compute(snapshot);
    });
    a.before = async ({ method, block }) => {
      if (method !== "eth_getCode" || block !== SECOND) return;
      finish();
      await sleep(300);
    };
    expect(await make()).toMatchObject({ snapshot: { block: SECOND } });
    expect(stages).toEqual([
      "reading",
      `reading ${FIRST}`,
      `computing ${FIRST}`,
      "reading",
      `reading ${SECOND}`,
      `computing ${SECOND}`,
      `checking ${SECOND}`,
    ]);
  });
});

describe.concurrent("v4 pools that the index hasn't seen yet", () => {
  const knowing = (v4Pools: readonly V4Pool[], indexedTo: bigint | null) => ({
    known: async () => ({ ...INDEXED, v4Pools, indexedTo }),
  });
  const searches = ({ questions }: Source) => questions.filter(({ method }) => method === "eth_getLogs");

  it("come from the chain, and the report says that none is missing", async () => {
    const { a, b, warnings, make } = setup(knowing([], FIRST - 5n));
    const asked: bigint[][] = [];
    a.created = (from, to) => {
      asked.push([from, to]);
      return [KEY];
    };
    const report = await make();
    expect(report).toMatchObject({ hash: S2_HASH, check: { status: "match" }, meta: { indexPercent: 100 } });
    expect(report.meta.v4Pools).toEqual([KEY]);
    expect(report.meta.requests).toBe(a.questions.length + b.questions.length);
    // Both sources read this pool, but only the first one looks for it.
    expect(asked).toEqual([[FIRST - 4n, FIRST]]);
    expect(searches(b)).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("count once if the index has them too", async () => {
    const { a, make } = setup(knowing([KEY], FIRST - 5n));
    a.created = () => [KEY];
    expect(await make()).toMatchObject({ hash: S2_HASH, meta: { indexPercent: 100, v4Pools: [KEY] } });
  });

  it("may be missing if the chain can't be searched, and the report says so", async () => {
    for (const [percent, said] of [
      [100, 99],
      [40, 40],
    ]) {
      const { a, warnings, make } = setup({
        known: async () => ({ ...INDEXED, v4Pools: [KEY], indexedTo: FIRST - 5n, percent: percent as number }),
      });
      a.before = ({ method }) => {
        if (method === "eth_getLogs") throw nodeError(-32_005, "query timeout exceeded");
      };
      expect(await make()).toMatchObject({ hash: S2_HASH, meta: { sources: 2, indexPercent: said } });
      expect(warnings).toEqual(["couldn't look for the newest v4 pools"]);
    }
  });

  it("may be missing if the only node that could be asked is behind, and the report says so", async () => {
    // The first URL is too busy for this question, and the second one doesn't have the report's block yet.
    const [first, spare] = [new Source(FIRST - BETWEEN), new Source(FIRST - 5n)];
    first.before = ({ method }) => {
      if (method === "eth_getLogs") throw nodeError(-32_005, "rate limit exceeded");
    };
    const { warnings, make } = setup({
      a: createRpc([await serve(first), await serve(spare)]),
      ...knowing([KEY], FIRST - 5n),
    });
    expect(await make()).toMatchObject({ hash: S2_HASH, meta: { indexPercent: 97, v4Pools: [KEY] } });
    expect(searches(spare)).toEqual([]);
    expect(warnings).toEqual(["couldn't look for the newest v4 pools"]);
    // Once it has the block, it's believed.
    spare.head = FIRST + 100n;
    spare.created = () => [KEY];
    first.head = FIRST - BETWEEN;
    expect(await make()).toMatchObject({ hash: S2_HASH, meta: { indexPercent: 100 } });
  });

  it("aren't looked for if the index is complete, or too far behind", async () => {
    for (const indexedTo of [FIRST, FIRST + 1n, FIRST - 100_001n, null]) {
      const { a, make } = setup(knowing([KEY], indexedTo));
      expect(await make()).toMatchObject({ hash: S2_HASH, meta: { indexPercent: 97 } });
      expect(searches(a)).toEqual([]);
    }
  });
});

describe.concurrent("the check of a report", () => {
  const forgotten = ({ quotes }: Question) => {
    if (quotes) throw nodeError(-32_000, "missing trie node 12ab (path )");
  };
  const asked = ({ questions }: Source) => questions.filter(({ quotes }) => quotes).length;

  it("asks the second source only if the first one has forgotten the block", async () => {
    const usual = setup();
    await usual.make();
    expect([asked(usual.a), asked(usual.b)]).toEqual([1, 0]);

    const { a, b, make } = setup();
    a.before = forgotten;
    expect(await make()).toMatchObject({ hash: S2_HASH, check: { status: "match" }, meta: { sources: 2 } });
    expect([asked(a), asked(b)]).toEqual([1, 1]);
  });

  it("can be missing, and the report is there all the same", async () => {
    const { a, b, make } = setup();
    a.before = forgotten;
    b.before = forgotten;
    const { hash, check } = await make();
    expect(hash).toBe(S2_HASH);
    expect(check.status).toBe("unavailable");
    expect(new Set(check.legs.map(({ result, quoted }) => `${result} ${quoted}`))).toEqual(
      new Set(["unavailable null"]),
    );
  });

  it("marks a report that differs from Uniswap by one unit, and doesn't look for a better answer", async () => {
    const { a, b, make } = setup();
    a.quote = (out) => out + 1n;
    const { hash, check } = await make();
    expect(hash).toBe(S2_HASH);
    expect(check.status).toBe("differs");
    expect(check.legs.every(({ result }) => result === "differs")).toBe(true);
    expect(asked(b)).toBe(0);
  });

  it("doesn't take another block at the same height for a difference", async () => {
    const { a, warnings, make } = setup();
    let replaced = false;
    a.before = ({ quotes, block }) => {
      if (quotes) replaced = block === FIRST;
    };
    a.quote = (out) => (replaced ? out + 1n : out);
    a.hashOf = (block) => word(replaced && block === FIRST ? 1n : block);
    expect(await make()).toMatchObject({ snapshot: { block: SECOND }, check: { status: "match" } });
    expect(a.latest).toEqual([FIRST, SECOND]);
    expect(warnings).toEqual([AGAIN]);
  });
});
