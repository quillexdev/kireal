import { type Address, type Hex, PIPS, type PoolState, sell, tickAtSqrtPrice } from "@kireal/engine";
import { locksAbi } from "@kireal/engine/abi";
import {
  type Abi,
  concat,
  createPublicClient,
  custom,
  decodeDeployData,
  decodeFunctionData,
  encodeAbiParameters,
  encodeErrorResult,
  encodeEventTopics,
  encodeFunctionData,
  encodeFunctionResult,
  encodePacked,
  hexToBigInt,
  keccak256,
  numberToHex,
  type PublicClient,
  pad,
  parseAbi,
  parseAbiParameters,
  RpcRequestError,
  toHex,
} from "viem";
import type { Random } from "../../../engine/vectors/random.mjs";
import {
  erc20Abi,
  limitedCallAbi,
  multicallAbi,
  poolManagerAbi,
  poolStorageAbi,
  trialSalesAbi,
  v2FactoryAbi,
  v2PairAbi,
  v3FactoryAbi,
  v3PoolAbi,
  v3QuoterAbi,
  v4QuoterAbi,
} from "./abis.ts";
import { ETH, MAINNET, MULTICALL3, type UniswapContracts } from "./config.ts";
import type { V4Pool, V4PoolKey } from "./pools-v4.ts";
import { TRIAL_SALES } from "./trial-code.ts";
import type { TrialSale } from "./trials.ts";

/** What a contract does when it refuses a call. */
export class Revert extends Error {
  constructor(readonly data: Hex = "0x") {
    super("reverted");
  }
}
export type FakeContract = (data: Hex) => Hex;

/** What the running call has left. Fake contracts answer at once, so only one can be running. */
let gas = Number.POSITIVE_INFINITY;

export const gasLeft = (): number => gas;
/** Uses gas, inside a fake contract. A call that has less than this uses up all of it and fails without a reason. */
export function useGas(amount: number): void {
  if (amount > gas) burnGas();
  gas -= amount;
}
/** Uses up everything that the call was given, like a loop without an end. */
export function burnGas(): never {
  if (gas !== Number.POSITIVE_INFINITY) gas = 0;
  throw new Revert();
}

/** A contract made of plain functions. One that isn't there refuses the call. */
export function contract(abi: Abi, functions: Readonly<Record<string, (...args: never[]) => unknown>>): FakeContract {
  return (data) => {
    const { functionName, args = [] } = decodeFunctionData({ abi, data });
    const work = functions[functionName] as ((...args: readonly unknown[]) => unknown) | undefined;
    if (!work) throw new Revert();
    return encodeFunctionResult({ abi, functionName, result: work(...args) } as Parameters<
      typeof encodeFunctionResult
    >[0]);
  };
}

/** A question inside a request. Only Uniswap's own multicall can limit its gas. */
export interface Question {
  readonly to: Address;
  readonly data: Hex;
  readonly limit: number;
}

export interface FakeLog {
  readonly address: Address;
  readonly topics: readonly Hex[];
  readonly data: Hex;
  readonly block: bigint;
}

const bytesIn = (data: Hex) => (data.length - 2) / 2;
/** What it costs to have this much data in memory. */
const memoryGas = (data: Hex) => {
  const words = Math.ceil(bytesIn(data) / 32);
  return 3 * words + Math.floor(words ** 2 / 512);
};
const TRANSACTION_GAS = 21_000;
/** Makes a contract, and the seller that TrialSales makes first. */
const CREATION_GAS = 700_000;
const BYTE_GAS = 16;
// Measured with the bytecode of UniswapInterfaceMulticall: what a question costs in addition to the call itself. The
// first part is inside the `gasUsed` that it reports.
const CALL_GAS = 2_600;
const LOOP_GAS = 1_500;

interface LogFilter {
  readonly address: Address;
  readonly topics?: readonly (Hex | readonly Hex[] | null)[];
  readonly fromBlock: Hex;
  readonly toBlock: Hex;
}

/** Runs a contract with this much gas. */
function run(work: FakeContract, data: Hex, given: number): { success: boolean; returnData: Hex; used: number } {
  const outside = gas;
  gas = given;
  try {
    let success = true;
    let returnData: Hex;
    try {
      returnData = work(data);
    } catch (error) {
      if (!(error instanceof Revert)) throw error;
      success = false;
      returnData = error.data;
    }
    if (memoryGas(returnData) > gas) return { success: false, returnData: "0x", used: given };
    return { success, returnData, used: given - gas + memoryGas(returnData) };
  } finally {
    gas = outside;
  }
}

/** A chain in memory, for tests. It answers the few questions that this package asks a node. */
export class FakeChain {
  readonly contracts = new Map<Address, FakeContract>();
  readonly logs: FakeLog[] = [];
  /** Every request, with the block that it was about. */
  readonly requests: { readonly method: string; readonly block: bigint; readonly calls: number }[] = [];
  block = 1_000n;
  timestamp = 1_800_000_000n;
  /** How long the data of one call may be, as text. One of the real RPCs refuses a body of more than 256 KB. */
  mostData = 255_000;
  /** Runs before each request. It may throw what a node would answer. `gas` is what the request may use. */
  before: (method: string, calls: readonly Question[], gas: number) => void | Promise<void> = () => {};
  /** What arrives when somebody sells in a v4 pool. It throws `notEnoughLiquidity` if the pool can't take all of it. */
  sell: (sale: TrialSale) => bigint = () => {
    throw new Revert();
  };
  /** The most gas that this node gives a call, whatever it's asked for. */
  mostGas = 50_000_000;

  /** `limited` is where Uniswap's own multicall is. */
  constructor(readonly limited: Address = MAINNET.uniswap.multicall) {}

  hashOf(block: bigint): Hex {
    return toHex(block, { size: 32 });
  }

  readonly client: PublicClient = createPublicClient({
    cacheTime: 0,
    ccipRead: false,
    transport: custom({ request: (request) => this.answer(request as never) }, { retryCount: 0 }),
  });

  private async answer({ method, params }: { method: string; params: readonly unknown[] }): Promise<unknown> {
    if (method === "eth_chainId") return "0xb626";
    if (method === "eth_blockNumber") return toHex(this.block);
    if (method === "eth_getLogs") return this.logsFor(params[0] as LogFilter);
    const at = params[method === "eth_getBlockByNumber" ? 0 : 1] as Hex | "latest";
    const block = at === "latest" ? this.block : hexToBigInt(at);
    const call = params[0] as { to?: Address; data: Hex; gas?: Hex };
    const questions = method === "eth_call" ? this.questionsIn(call) : [];
    const given = Math.min(this.mostGas, Number(call.gas ?? this.mostGas));
    this.requests.push({ method, block, calls: questions.length });
    await this.before(method, questions, given);
    if (method === "eth_getBlockByNumber") {
      if (block > this.block) return null;
      const header = { number: toHex(block), hash: this.hashOf(block), timestamp: toHex(this.timestamp) };
      return { ...header, transactions: [], difficulty: "0x0", gasLimit: "0x0", gasUsed: "0x0", size: "0x0" };
    }
    if (method === "eth_getCode") return this.contracts.has(params[0] as Address) ? "0x01" : "0x";
    if (method !== "eth_call") throw new Error(`Unknown ${method}`);
    if (call.data.length > this.mostData) {
      throw nodeError(-32600, `The request is too large: ${call.data.length} characters of data`);
    }
    const available = given - TRANSACTION_GAS - BYTE_GAS * bytesIn(call.data);
    if (call.to === undefined) return this.trySales(call.data, available - CREATION_GAS);
    const answers = this.askAll(questions, available);
    return call.to === MULTICALL3
      ? encodeFunctionResult({ abi: multicallAbi, functionName: "aggregate3", result: answers })
      : encodeFunctionResult({ abi: limitedCallAbi, functionName: "multicall", result: [block, answers] });
  }

  private async logsFor({ address, topics = [], fromBlock, toBlock }: LogFilter): Promise<unknown> {
    const [from, to] = [hexToBigInt(fromBlock), hexToBigInt(toBlock)];
    this.requests.push({ method: "eth_getLogs", block: to, calls: 0 });
    await this.before("eth_getLogs", [], 0);
    // At each place, any of the given topics will do. Nothing given means that everything will.
    const fits = (log: FakeLog) =>
      topics.every((wanted, i) => !wanted || [wanted].flat().includes(log.topics[i] ?? "0x"));
    return this.logs
      .filter((log) => log.address === address && log.block >= from && log.block <= to && fits(log))
      .map(({ block, ...log }, i) => {
        const place = { blockNumber: toHex(block), blockHash: this.hashOf(block), logIndex: toHex(i) };
        return { ...log, ...place, transactionHash: this.hashOf(block), transactionIndex: "0x0", removed: false };
      });
  }

  private questionsIn({ to, data }: { readonly to?: Address; readonly data: Hex }): Question[] {
    const lower = (address: Address) => address.toLowerCase() as Address;
    if (to === undefined) {
      const [manager, , limit, sales] = decodeDeployData({ abi: trialSalesAbi, bytecode: TRIAL_SALES, data }).args;
      return sales.map(() => ({ to: lower(manager), data: "0x", limit: Number(limit) }));
    }
    if (to === MULTICALL3) {
      const [calls] = decodeFunctionData({ abi: multicallAbi, data }).args;
      const limit = Number.POSITIVE_INFINITY;
      return calls.map(({ target, callData }) => ({ to: lower(target), data: callData, limit }));
    }
    if (to !== this.limited) throw new Error(`Nobody answers calls to ${to}`);
    const [calls] = decodeFunctionData({ abi: limitedCallAbi, data }).args;
    return calls.map(({ target, gasLimit, callData }) => ({
      to: lower(target),
      data: callData,
      limit: Number(gasLimit),
    }));
  }

  /** Does what contracts/lens/TrialSales.sol does, whose own tests are in contracts/test. */
  private trySales(data: Hex, available: number): Hex {
    const [, quoter, gasLimit, sales] = decodeDeployData({ abi: trialSalesAbi, bytecode: TRIAL_SALES, data }).args;
    const limit = Number(gasLimit);
    const enough = 2 * (limit + Math.floor(limit / 63)) + 6_400 * sales.length + 200_000;
    let left = available;
    const ranOut = 4n << 248n;
    const words: bigint[] = [];
    for (const [i, { pool, zeroForOne, amount }] of sales.entries()) {
      if (left < enough) break;
      const before = sales[i - 1];
      if (words[i - 1] === ranOut && before && idOf(before.pool) === idOf(pool)) {
        words.push(ranOut);
        continue;
      }
      const poolKey = { ...pool, hooks: pool.hooks.toLowerCase() as Address };
      const sale = run(() => toHex(this.sell({ pool: poolKey, zeroForOne, amount }), { size: 32 }), "0x", limit);
      left -= sale.used;
      let answer = sale;
      const quoting = this.contracts.get(quoter.toLowerCase() as Address);
      if (sale.success) {
        const params = { poolKey, zeroForOne, exactAmount: amount, hookData: "0x" } as const;
        const question = encodeFunctionData({
          abi: v4QuoterAbi,
          functionName: "quoteExactInputSingle",
          args: [params],
        });
        answer = quoting ? run(quoting, question, limit) : { success: false, returnData: "0x", used: 0 };
        left -= answer.used;
      }
      const same = answer.success && answer.returnData.slice(0, 66) === sale.returnData;
      if (same) words.push((1n << 248n) | BigInt(sale.returnData));
      else if (sale.returnData === notEnoughLiquidity(idOf(poolKey)).data) words.push(2n << 248n);
      else words.push(!answer.success && answer.used > (limit * 3) / 4 ? ranOut : 3n << 248n);
    }
    const all = sales.map((_, i) => words[i] ?? 0n);
    return encodeAbiParameters(parseAbiParameters("uint256[]"), [all]);
  }

  /** Asks one question after the other, as both multicalls do. They share the gas of the request. */
  private askAll(questions: readonly Question[], available: number) {
    let left = available;
    const answers = questions.map(({ to, data, limit }) => {
      const work = this.contracts.get(to);
      // Whoever calls a contract always keeps 1/64 of what it has.
      const given = Math.max(0, Math.min(limit, left - Math.floor(left / 64)));
      // A call to an address without code succeeds, and returns nothing.
      const { success, returnData, used } = work
        ? run(work, data, given)
        : { success: true, returnData: "0x" as Hex, used: 0 };
      // The answer is copied twice: into the memory of the multicall, and into its own answer.
      left -= CALL_GAS + used + LOOP_GAS + 2 * memoryGas(returnData);
      return { success, returnData, gasUsed: BigInt(CALL_GAS + used) };
    });
    if (left < 0) throw nodeError(-32000, "out of gas");
    return answers;
  }
}

/** An error that a node answers with. */
export function nodeError(code: number, message: string): RpcRequestError {
  return new RpcRequestError({ body: {}, url: "http://node", error: { code, message } });
}

/** Liquidity between two ticks. */
export interface Position {
  readonly lower: number;
  readonly upper: number;
  readonly liquidity: bigint;
}
/** Everything about a pool that decides what a swap in it gives, except for the fee. */
export interface Market {
  readonly spacing: number;
  readonly sqrtPrice: bigint;
  /** Only needed after a sale that stopped exactly on a tick: the pool then counts as being below it. */
  readonly tick?: number;
  readonly positions: readonly Position[];
}

// The engine says -0 for a price right above 1. Adding 0 makes that the 0 which a contract would say.
const tickOf = ({ sqrtPrice, tick }: Market) => tick ?? (sqrtPrice === 0n ? 0 : tickAtSqrtPrice(sqrtPrice) + 0);

/** A tick exists as long as a position ends there, also if what begins and what ends there is the same amount. */
function ticksOf({ positions }: Market): Map<number, { gross: bigint; net: bigint }> {
  const ticks = new Map<number, { gross: bigint; net: bigint }>();
  const add = (tick: number, liquidity: bigint, change: bigint) => {
    const { gross, net } = ticks.get(tick) ?? { gross: 0n, net: 0n };
    ticks.set(tick, { gross: gross + liquidity, net: net + change });
  };
  for (const { lower, upper, liquidity } of positions) {
    add(lower, liquidity, liquidity);
    add(upper, liquidity, -liquidity);
  }
  return ticks;
}
function bitmapOf(market: Market): Map<number, bigint> {
  const words = new Map<number, bigint>();
  for (const tick of ticksOf(market).keys()) {
    const index = tick / market.spacing;
    const word = Math.floor(index / 256);
    words.set(word, (words.get(word) ?? 0n) | (1n << BigInt(index - word * 256)));
  }
  return words;
}
const liquidityOf = (market: Market) => {
  const tick = tickOf(market);
  const active = market.positions.filter(({ lower, upper }) => lower <= tick && tick < upper);
  return active.reduce((sum, { liquidity }) => sum + liquidity, 0n);
};

/** What a snapshot has to say about a market. It follows from the positions, without reading any contract. */
export function stateOf(market: Market, pool: Pick<PoolState, "kind" | "id" | "zeroForOne" | "fee">): PoolState {
  const tick = tickOf(market);
  const ticks = [...ticksOf(market)]
    .filter(([at]) => (pool.zeroForOne ? at <= tick : at > tick))
    .sort(([a], [b]) => a - b)
    .map(([at, { net }]) => ({ tick: at, net }));
  const { sqrtPrice, spacing } = market;
  return { ...pool, sqrtPrice, tick, liquidity: liquidityOf(market), spacing, ticks };
}

/** Sells in any pool. The engine doesn't take one whose fee is everything, but with a hook such a pool has quotes. */
export function sellAnywhere(pool: PoolState, amount: bigint): ReturnType<typeof sell> {
  if (pool.fee < PIPS) return sell(pool, amount);
  const somebodyBuys = sell({ ...pool, fee: 0n }, 1n).used === 1n;
  return { used: somebodyBuys ? amount : 0n, out: 0n, state: pool };
}

/** Up to six positions, anywhere. Now and then two of them meet at a tick whose liquidity then doesn't change. */
export function randomMarket(r: Random, spacing: number, sqrtPrice: bigint): Market {
  const last = Math.floor(887_272 / spacing);
  const positions = Array.from({ length: r.int(1, 6) }, (): Position => {
    const lower = r.int(-last, last - 1);
    return { lower: lower * spacing, upper: r.int(lower + 1, last) * spacing, liquidity: 1n + r.sized(100) };
  });
  const first = positions[0] as Position;
  if (r.chance(0.5) && first.upper < last * spacing) {
    positions.push({ lower: first.upper, upper: last * spacing, liquidity: first.liquidity });
  }
  return { spacing, sqrtPrice, positions };
}

/** A v4 pool's ID: the hash of five words. */
function idOf({ currency0, currency1, fee, tickSpacing, hooks }: V4PoolKey): Hex {
  const word = (value: number) => numberToHex(value, { size: 32, signed: true });
  return keccak256(concat([pad(currency0), pad(currency1), word(fee), word(tickSpacing), pad(hooks)]));
}
// Where PoolManager has its pools, written after `StateLibrary` in v4-core and with other tools than the code uses.
const plus = (slot: Hex, offset: bigint) => toHex(hexToBigInt(slot) + offset, { size: 32 });
const stateSlot = (id: Hex) => keccak256(encodePacked(["bytes32", "bytes32"], [id, toHex(6n, { size: 32 })]));
const slotIn = (mapping: Hex, key: number) => keccak256(encodePacked(["int256", "bytes32"], [BigInt(key), mapping]));
/** What the code has to ignore: bits that Uniswap uses for something else, or for nothing yet. */
const JUNK = 0xa5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5n;

const quoterErrors = parseAbi([
  "error NotEnoughLiquidity(bytes32 poolId)",
  "error PoolNotInitialized()",
  "error UnexpectedRevertBytes(bytes revertData)",
  "error WrappedError(address target, bytes4 selector, bytes reason, bytes details)",
]);
/** How the v4 quoter passes on what went wrong inside of it. */
const unexpected = (data: Hex) =>
  new Revert(encodeErrorResult({ abi: quoterErrors, errorName: "UnexpectedRevertBytes", args: [data] }));
export const notEnoughLiquidity = (id: Hex): Revert =>
  unexpected(encodeErrorResult({ abi: quoterErrors, errorName: "NotEnoughLiquidity", args: [id] }));
/** What the v4 quoter answers when a hook refuses in `beforeSwap`. */
export function hookRefusal(hook: Address, reason: Hex): Revert {
  const args = [hook, "0x575e24b4", reason, "0xa9e35b2f"] as const;
  return unexpected(encodeErrorResult({ abi: quoterErrors, errorName: "WrappedError", args }));
}

export const DYNAMIC_FEE = 0x800000;
const SLOT_GAS = 2_100;
const pairKey = (a: Address, b: Address) => [a.toLowerCase(), b.toLowerCase()].sort().join();
const addressOf = (...parts: readonly unknown[]) => `0x${keccak256(toHex(parts.join())).slice(26)}` as Address;

export interface FakeLock {
  readonly token: Address;
  readonly total: bigint;
  readonly released?: bigint;
  readonly start: bigint;
  readonly cliff?: bigint;
  readonly duration: bigint;
}
/** Answers instead of a quoter. `usual` is what Uniswap itself would say. */
export type Quote = (amount: bigint, usual: () => bigint) => bigint;

/** All contracts that a report reads, on a fake chain. What they say about a pool follows from its positions. */
export class FakeUniswap {
  readonly chain: FakeChain;
  /** The storage of PoolManager. */
  readonly storage = new Map<Hex, Hex>();
  /** What the quoters say about a pool, by its ID. Without an entry they tell the truth. */
  readonly quotes = new Map<Hex, Quote>();
  /** What a sale in a v4 pool really gets, by the pool's ID. Without an entry it's what the quoter says. */
  readonly pays = new Map<Hex, Quote>();
  private readonly spacings = new Map([100, 500, 3000, 10000].map((fee, i) => [fee, [1, 10, 60, 200][i] as number]));
  private readonly v3 = new Map<string, { readonly address: Address; readonly fee: number; readonly market: Market }>();
  private readonly v4 = new Map<Hex, { readonly market: Market; readonly fees: { protocol: number; lp: number } }>();
  private readonly pairs = new Map<string, Address>();
  /** What each lock contract owes of a token. */
  private readonly owed = new Map<Address, (token: Address) => bigint>();

  constructor(readonly contracts: UniswapContracts = MAINNET.uniswap) {
    this.chain = new FakeChain(contracts.multicall);
    const put = (address: Address, work: FakeContract) => this.chain.contracts.set(address, work);
    if (contracts.v2Factory) {
      const getPair = (a: Address, b: Address) => this.pairs.get(pairKey(a, b)) ?? ETH;
      put(contracts.v2Factory, contract(v2FactoryAbi, { getPair }));
    }
    put(
      contracts.v3Factory,
      contract(v3FactoryAbi, {
        feeAmountTickSpacing: (fee: number) => this.spacings.get(fee) ?? 0,
        getPool: (a: Address, b: Address, fee: number) => this.v3.get(`${pairKey(a, b)},${fee}`)?.address ?? ETH,
      }),
    );
    put(
      contracts.poolManager,
      contract(poolStorageAbi, {
        extsload: (slots: readonly Hex[]) => {
          useGas(slots.length * (SLOT_GAS + 100));
          return slots.map((slot) => this.storage.get(slot) ?? toHex(0n, { size: 32 }));
        },
      }),
    );
    put(contracts.v3Quoter, contract(v3QuoterAbi, { quoteExactInputSingle: (sale: never) => this.quoteV3(sale) }));
    put(
      contracts.v4Quoter,
      contract(v4QuoterAbi, { quoteExactInputSingle: (sale: never) => [this.quoteV4(sale, this.quotes), 0n] }),
    );
    this.chain.sell = ({ pool, zeroForOne, amount }) => {
      const answers = new Map([...this.quotes, ...this.pays]);
      return this.quoteV4({ poolKey: pool, zeroForOne, exactAmount: amount }, answers);
    };
  }

  /** `balances` can still change after this. A lock contract that isn't in there has exactly what it owes. */
  addToken(
    address: Address,
    token: {
      readonly supply: bigint;
      readonly decimals?: number;
      readonly symbol?: string;
      readonly name?: string;
      readonly balances?: Readonly<Record<Address, bigint>>;
    },
  ): void {
    const { supply, decimals = 18, symbol = "TEST", name = "Test Token", balances = {} } = token;
    const read = <T>(value: T) => {
      useGas(SLOT_GAS);
      return value;
    };
    const balanceOf = (account: Address) => {
      const holder = account.toLowerCase() as Address;
      return read(balances[holder] ?? this.owed.get(holder)?.(address) ?? 0n);
    };
    const work = contract(erc20Abi, {
      symbol: () => read(symbol),
      name: () => read(name),
      decimals: () => read(decimals),
      totalSupply: () => read(supply),
      balanceOf,
    });
    this.chain.contracts.set(address, work);
  }

  addV3(token: Address, other: Address, fee: number, market: Market): Address {
    const key = `${pairKey(token, other)},${fee}`;
    const address = addressOf("v3", key);
    this.spacings.set(fee, market.spacing);
    this.v3.set(key, { address, fee, market });
    const [words, ticks] = [bitmapOf(market), ticksOf(market)];
    const read = <T>(slots: number, value: T) => {
      useGas(slots * SLOT_GAS);
      return value;
    };
    const work = contract(v3PoolAbi, {
      slot0: () => read(1, [market.sqrtPrice, tickOf(market), 1, 2, 3, 0x55, true]),
      liquidity: () => read(1, liquidityOf(market)),
      tickBitmap: (word: number) => read(1, words.get(word) ?? 0n),
      ticks: (at: number) => {
        const { gross, net } = ticks.get(at) ?? { gross: 0n, net: 0n };
        return read(4, [gross, net, JUNK, JUNK, -7n, JUNK, 7, gross > 0n]);
      },
    });
    this.chain.contracts.set(address, work);
    return address;
  }

  /**
   * `protocol` has the fee for zeroForOne in its lower 12 bits, and the one for the other direction above them.
   * `opened` is the block whose log says that the pool exists.
   */
  addV4(
    key: Omit<V4PoolKey, "tickSpacing">,
    market: Market,
    { protocol = 0, lp = key.fee === DYNAMIC_FEE ? 0 : key.fee, opened = 9_500n } = {},
  ): V4Pool {
    const { currency0, currency1, fee, hooks } = key;
    const whole = { currency0, currency1, fee, tickSpacing: market.spacing, hooks };
    const id = idOf(whole);
    this.v4.set(id, { market, fees: { protocol, lp } });

    const at = stateSlot(id);
    const { storage } = this;
    const slot0 = ["uint24", "uint24", "uint24", "int24", "uint160"] as const;
    const upper = Number(JUNK & 0xffffffn);
    if (market.sqrtPrice > 0n) {
      storage.set(at, encodePacked(slot0, [upper, lp, protocol, tickOf(market), market.sqrtPrice]));
      storage.set(plus(at, 3n), encodePacked(["uint128", "uint128"], [JUNK, liquidityOf(market)]));
      for (const growth of [1n, 2n]) storage.set(plus(at, growth), toHex(JUNK, { size: 32 }));
      const topics = encodeEventTopics({ abi: poolManagerAbi, args: { id, currency0, currency1 } }) as Hex[];
      const rest = [fee, market.spacing, hooks, market.sqrtPrice, tickOf(market)] as const;
      const data = encodeAbiParameters(parseAbiParameters("uint24, int24, address, uint160, int24"), rest);
      this.chain.logs.push({ address: this.contracts.poolManager, topics, data, block: opened });
    }
    for (const [tick, { gross, net }] of ticksOf(market)) {
      const slot = slotIn(plus(at, 4n), tick);
      storage.set(slot, encodePacked(["int128", "uint128"], [net, gross]));
      for (const growth of [1n, 2n]) storage.set(plus(slot, growth), toHex(JUNK, { size: 32 }));
    }
    for (const [n, flags] of bitmapOf(market)) storage.set(slotIn(plus(at, 5n), n), toHex(flags, { size: 32 }));
    return { ...whole, id };
  }

  addV2(token: Address, other: Address, reserves: { readonly token: bigint; readonly other: bigint }): Address {
    const pair = addressOf("v2", pairKey(token, other));
    this.pairs.set(pairKey(token, other), pair);
    const [first, second] = token < other ? [reserves.token, reserves.other] : [reserves.other, reserves.token];
    this.chain.contracts.set(pair, contract(v2PairAbi, { getReserves: () => [first, second, 7] }));
    return pair;
  }

  /** The first lock has the ID 1, as in KirealLocks. */
  addLocks(address: Address, locks: readonly FakeLock[]): void {
    const own = (token: Address) => locks.filter((lock) => lock.token === token.toLowerCase());
    const lockedOf = (token: Address) =>
      own(token).reduce((sum, { total, released = 0n }) => sum + total - released, 0n);
    this.owed.set(address, lockedOf);
    const work = contract(locksAbi, {
      lockCount: () => BigInt(locks.length),
      lockedOf,
      getLock: (id: bigint) => {
        useGas(6 * SLOT_GAS);
        const lock = locks[Number(id) - 1];
        if (!lock) throw new Revert("0x5a5a5a5a");
        const { released = 0n, cliff = lock.start } = lock;
        return { ...lock, released, cliff, beneficiary: ETH, creator: ETH, transferable: true };
      },
    });
    this.chain.contracts.set(address, work);
  }

  /** What a snapshot has to contain about a pool, by its ID or its address. */
  state(id: Hex, zeroForOne: boolean): PoolState {
    const v3 = [...this.v3.values()].find(({ address }) => address === id);
    if (v3) return stateOf(v3.market, { kind: "v3", id, zeroForOne, fee: BigInt(v3.fee) });
    const pool = this.v4.get(id);
    if (!pool) throw new Error(`There is no pool ${id}`);
    const protocol = zeroForOne ? pool.fees.protocol % 4096 : Math.floor(pool.fees.protocol / 4096);
    // The liquidity providers' fee applies to what the protocol leaves, and it's rounded up.
    const fee = protocol + Math.ceil((pool.fees.lp * (1_000_000 - protocol)) / 1_000_000);
    return stateOf(pool.market, { kind: "v4", id, zeroForOne, fee: BigInt(fee) });
  }

  /** Sells in a pool, for the gas that this takes in a quoter. */
  private swap(pool: PoolState, amount: bigint): ReturnType<typeof sell> {
    const sale = sellAnywhere(pool, amount);
    const { tick } = sale.state;
    const crossed = pool.ticks.filter((row) => (pool.zeroForOne ? row.tick > tick : row.tick <= tick)).length;
    useGas(100_000 + crossed * 25_000 + Math.ceil((Math.abs(pool.tick - tick) / pool.spacing / 256) * 2_500));
    return sale;
  }

  private quoteV3(sale: { tokenIn: Address; tokenOut: Address; amountIn: bigint; fee: number }) {
    const pool = this.v3.get(`${pairKey(sale.tokenIn, sale.tokenOut)},${sale.fee}`);
    if (!pool) throw new Revert();
    // QuoterV2 doesn't mind if the pool takes less than all of it.
    const zeroForOne = sale.tokenIn.toLowerCase() < sale.tokenOut.toLowerCase();
    const usual = () => this.swap(this.state(pool.address, zeroForOne), sale.amountIn).out;
    return [this.quotes.get(pool.address)?.(sale.amountIn, usual) ?? usual(), 0n, 0, 0n];
  }

  private quoteV4(
    sale: { poolKey: V4PoolKey; zeroForOne: boolean; exactAmount: bigint },
    answers: ReadonlyMap<Hex, Quote>,
  ): bigint {
    const id = idOf(sale.poolKey);
    if (!this.v4.has(id)) throw unexpected(encodeErrorResult({ abi: quoterErrors, errorName: "PoolNotInitialized" }));
    const usual = () => {
      const pool = this.state(id, sale.zeroForOne);
      // The quoter turns the amount into an int128. If that makes it negative, it asks for an exact output instead.
      const amount = BigInt.asIntN(128, sale.exactAmount);
      if (amount < 0n) {
        if (this.swap(pool, 1n << 200n).out < -amount) throw notEnoughLiquidity(id);
        return -amount;
      }
      const { used, out } = this.swap(pool, amount);
      if (used !== amount) throw notEnoughLiquidity(id);
      return out;
    };
    return answers.get(id)?.(sale.exactAmount, usual) ?? usual();
  }
}
