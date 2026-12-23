import { createServer, type IncomingMessage, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import {
  ETH,
  erc20Abi,
  limitedCallAbi,
  MAINNET,
  poolManagerAbi,
  poolStorageAbi,
  type V4Pool,
  v2FactoryAbi,
  v3FactoryAbi,
  v3PoolAbi,
  v3QuoterAbi,
  v4PoolId,
  v4QuoterAbi,
} from "@kireal/chain";
import { contract, FakeChain, Revert } from "@kireal/chain/testing";
import { type Address, type Hex, sqrtPriceAtTick } from "@kireal/engine";
import {
  concat,
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionResult,
  hexToBigInt,
  keccak256,
  numberToHex,
  pad,
  parseAbiParameters,
  RpcRequestError,
} from "viem";
import { run } from "./run.ts";

/** Runs a command and keeps what it writes. */
export async function call(...argv: string[]) {
  const [out, err]: [string[], string[]] = [[], []];
  const code = await run(argv, { out: (text) => out.push(text), err: (text) => err.push(text) });
  return { code, out: out.join(""), err: err.join("") };
}

const { uniswap } = MAINNET;
/** Below WETH, so a sale lowers the price of the v3 pool. */
export const TOKEN = `0x${"01".repeat(20)}` as Address;
export const V3_POOL = `0x${"33".repeat(20)}` as Address;
const key = { currency0: ETH, currency1: TOKEN, fee: 500, tickSpacing: 10, hooks: ETH };
export const V4_POOL: V4Pool = { ...key, id: v4PoolId(key) };

/** One token on a chain in memory, with a node and an API that tell about it over HTTP. */
export class World {
  readonly fake = new FakeChain();
  chainId = MAINNET.chainId;
  supply = 10n ** 24n;
  readonly balances = new Map<string, bigint>([
    [V3_POOL, 3n * 10n ** 20n],
    [uniswap.poolManager, 2n * 10n ** 20n],
  ]);
  /** The v4 pools, with the block in which each one was created. */
  created: { readonly block: bigint; readonly pool: V4Pool }[] = [{ block: 9_500n, pool: V4_POOL }];
  /** The blocks that somebody searched for events. Null if the node doesn't have them. */
  searched: { readonly from: bigint; readonly to: bigint }[] | null = [];
  /** How many blocks appear while somebody searches. */
  growth = 0n;
  /** What Uniswap's quoters pay. Null is a refusal. */
  quote: (pool: "v3" | "v4", amount: bigint) => bigint | null = () => null;
  /** What the API answers. Everything else doesn't exist there. */
  readonly published = new Map<string, unknown>();
  rpc = "";
  api = "";
  private readonly stops: (() => void)[] = [];

  constructor() {
    // Robinhood Chain had no v4 pools before block 9070.
    this.fake.block = 20_000n;
    const { contracts } = this.fake;
    contracts.set(
      TOKEN,
      contract(erc20Abi, {
        symbol: () => "TEST",
        name: () => "Test Token",
        decimals: () => 18,
        totalSupply: () => this.supply,
        balanceOf: (account: Address) => this.balances.get(account.toLowerCase()) ?? 0n,
      }),
    );
    contracts.set(uniswap.v2Factory as Address, contract(v2FactoryAbi, { getPair: () => ETH }));
    contracts.set(
      uniswap.v3Factory,
      contract(v3FactoryAbi, {
        feeAmountTickSpacing: (fee: number) => (fee === 3000 ? 60 : 0),
        getPool: (token: Address, other: Address, fee: number) => {
          const isPool =
            fee === 3000 && [token, other].map((a) => a.toLowerCase()).join() === `${TOKEN},${uniswap.weth}`;
          return isPool ? V3_POOL : ETH;
        },
      }),
    );
    const price = sqrtPriceAtTick(0);
    contracts.set(
      V3_POOL,
      contract(v3PoolAbi, {
        slot0: () => [price, 0, 0, 1, 1, 0, true],
        liquidity: () => 10n ** 22n,
        tickBitmap: () => 0n,
        ticks: () => [0n, 0n, 0n, 0n, 0n, 0n, 0, false],
      }),
    );
    contracts.set(
      uniswap.poolManager,
      contract(poolStorageAbi, {
        // None of the pools has a tick, so the other slots are empty.
        extsload: (slots: readonly string[]) => {
          const filled = new Map(
            this.created.flatMap(({ pool: { id, fee } }) => {
              const at = hexToBigInt(keccak256(concat([id, numberToHex(6, { size: 32 })])));
              return [[at, price | (BigInt(fee) << 208n)] as const, [at + 3n, 10n ** 22n] as const];
            }),
          );
          return slots.map((slot) => numberToHex(filled.get(BigInt(slot)) ?? 0n, { size: 32 }));
        },
      }),
    );
    const paid = (pool: "v3" | "v4", amount: bigint) => {
      const out = this.quote(pool, amount);
      if (out === null) throw new Revert();
      return out;
    };
    contracts.set(
      uniswap.v3Quoter,
      contract(v3QuoterAbi, {
        quoteExactInputSingle: ({ amountIn }: { amountIn: bigint }) => [paid("v3", amountIn), 0n, 0, 0n],
      }),
    );
    contracts.set(
      uniswap.v4Quoter,
      contract(v4QuoterAbi, {
        quoteExactInputSingle: ({ exactAmount }: { exactAmount: bigint }) => [paid("v4", exactAmount), 0n],
      }),
    );
  }

  async start(): Promise<this> {
    this.rpc = await this.serve(async (request, response) => {
      const { id, method, params } = JSON.parse(await textOf(request)) as {
        id: number;
        method: string;
        params: never[];
      };
      const answer = await this.answer(method, params).then(
        (result) => ({ result }),
        (error) => {
          const { code, details } =
            error instanceof RpcRequestError ? error : { code: -32_601, details: String(error) };
          return { error: { code, message: details } };
        },
      );
      response.setHeader("Content-Type", "application/json").end(JSON.stringify({ jsonrpc: "2.0", id, ...answer }));
    });
    this.api = await this.serve((request, response) => {
      const answer = this.published.get(request.url ?? "");
      response.statusCode = answer === undefined ? 404 : 200;
      response.end(answer instanceof Uint8Array ? answer : JSON.stringify(answer));
    });
    return this;
  }
  stop(): void {
    for (const stop of this.stops) stop();
  }

  private async serve(listener: RequestListener): Promise<string> {
    const server = createServer(listener);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    this.stops.push(() => server.close());
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  private async answer(method: string, params: never[]): Promise<unknown> {
    if (method === "eth_chainId") return numberToHex(this.chainId);
    if (method === "eth_getLogs") {
      if (!this.searched) throw new Error("the method eth_getLogs is not available");
      return this.logs(...(params as unknown as [LogFilter]));
    }
    const [{ to = "", data = "0x" } = {}] = params as { to?: string; data?: Hex }[];
    if (method === "eth_call" && to === uniswap.multicall) return this.limited(data);
    return this.fake.client.request({ method, params } as never);
  }

  private logs({ fromBlock, toBlock, topics }: LogFilter) {
    const [from, to] = [hexToBigInt(fromBlock), hexToBigInt(toBlock)];
    this.searched?.push({ from, to });
    this.fake.block += this.growth;
    return this.created
      .filter(({ block }) => block >= from && block <= to)
      .map(({ block, pool }) => ({
        address: uniswap.poolManager,
        topics: encodeEventTopics({ abi: poolManagerAbi, eventName: "Initialize", args: pool }),
        data: encodeAbiParameters(parseAbiParameters("uint24, int24, address, uint160, int24"), [
          pool.fee,
          pool.tickSpacing,
          pool.hooks,
          1n << 96n,
          0,
        ]),
        blockNumber: numberToHex(block),
        blockHash: this.fake.hashOf(block),
        transactionHash: pad("0x1"),
        transactionIndex: "0x0",
        logIndex: "0x0",
        removed: false,
      }))
      .filter((log) => topics.every((wanted, i) => !wanted || [wanted].flat().includes(log.topics[i] as Hex)));
  }

  /** Uniswap's multicall. */
  private limited(data: Hex): Hex {
    const [calls] = decodeFunctionData({ abi: limitedCallAbi, data }).args;
    const results = calls.map(({ target, callData }) => {
      try {
        const returnData = this.fake.contracts.get(target.toLowerCase() as Address)?.(callData) ?? "0x";
        return { success: true, gasUsed: 30_000n, returnData };
      } catch (error) {
        if (error instanceof Revert) return { success: false, gasUsed: 30_000n, returnData: error.data };
        throw error;
      }
    });
    return encodeFunctionResult({ abi: limitedCallAbi, functionName: "multicall", result: [1n, results] });
  }
}
interface LogFilter {
  readonly fromBlock: Hex;
  readonly toBlock: Hex;
  readonly topics: readonly (Hex | readonly Hex[] | null)[];
}

async function textOf(request: IncomingMessage): Promise<string> {
  let text = "";
  for await (const part of request) text += part;
  return text;
}
