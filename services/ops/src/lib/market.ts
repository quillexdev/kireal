import { ETH, v4PoolId } from "@kireal/chain";
import { type Address, type Hex, MAX_SQRT_PRICE, MIN_SQRT_PRICE, Q96, sqrtPriceAtTick } from "@kireal/engine";
import {
  encodeAbiParameters,
  encodeDeployData,
  encodeFunctionData,
  getCreate2Address,
  keccak256,
  maxUint128,
  parseAbi,
  parseAbiParameters,
  toHex,
} from "viem";
import type { OpsContext } from "../context.ts";
import { readArtifact } from "./artifacts.ts";
import { infraAddress } from "./infra.ts";
import { type Request, sendAll } from "./send.ts";
import { testTokenAbi } from "./test-tokens.ts";
import type { Wallet } from "./wallets.ts";

const POOL_KEY =
  "struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }";
const deployerAbi = parseAbi(["function deploy(bytes32 salt, bytes code) returns (address at)"]);
const wethAbi = parseAbi(["function deposit() payable"]);
const rudeTokenAbi = parseAbi(["function behave(uint8 texts, uint8 balances)"]);
/** In the order of the contract: answers, returns megabytes, or uses up all gas. */
const MANNERS = ["good", "endless", "greedy"] as const;
export type Manners = (typeof MANNERS)[number];
export const v3AdminAbi = parseAbi([
  "function createPool(address tokenA, address tokenB, uint24 fee) returns (address pool)",
  "function enableFeeAmount(uint24 fee, int24 tickSpacing)",
  "function feeAmountTickSpacing(uint24 fee) view returns (int24)",
]);
const v3PoolAbi = parseAbi(["function initialize(uint160 sqrtPriceX96)"]);
export const v3HelperAbi = parseAbi([
  "function mint(address pool, int24 lower, int24 upper, uint128 liquidity) returns (uint256 amount0, uint256 amount1)",
  "function swap(address pool, bool zeroForOne, uint256 amount, uint160 limit) returns (int256 amount0, int256 amount1)",
]);
export const poolManagerAdminAbi = parseAbi([
  POOL_KEY,
  "function initialize(PoolKey key, uint160 sqrtPriceX96) returns (int24 tick)",
  "function protocolFeeController() view returns (address)",
  "function setProtocolFeeController(address controller)",
  "function setProtocolFee(PoolKey key, uint24 newProtocolFee)",
]);
const liquidityAbi = parseAbi([
  POOL_KEY,
  "struct Change { int24 tickLower; int24 tickUpper; int256 liquidityDelta; bytes32 salt; }",
  "function modifyLiquidity(PoolKey key, Change params, bytes hookData) payable returns (int256 delta)",
]);
export const v4SwapAbi = parseAbi([
  POOL_KEY,
  "struct SwapParams { bool zeroForOne; int256 amountSpecified; uint160 sqrtPriceLimitX96; }",
  "struct Settings { bool takeClaims; bool settleUsingBurn; }",
  "function swap(PoolKey key, SwapParams params, Settings settings, bytes hookData) payable returns (int256 delta)",
]);

/** Where the price can go no further. Uniswap doesn't accept the very last price as a limit. */
const END = { falling: MIN_SQRT_PRICE + 1n, rising: MAX_SQRT_PRICE - 1n } as const;
/** Gas limits, because a step can't be estimated before the ones ahead of it are in a block. */
const GAS = { deploy: 2_500_000n, createPool: 6_000_000n, simple: 200_000n, liquidity: 700_000n, swap: 5_000_000n };
/** Sent along with pools of plain ETH, because Uniswap rounds up what it takes. The router gives back the rest. */
const CHANGE = 10n;

/**
 * Liquidity from `from` to `to` ticks away from the price, counted in the direction in which sales of the token move
 * it. Ahead of the price it holds `quote` of the asset that the token is sold for. Behind it, it holds `tokens`.
 */
export type Position = { readonly from: number; readonly to: number } & (
  | { readonly quote: bigint }
  | { readonly tokens: bigint }
);
export interface PoolRef {
  readonly kind: "v3" | "v4";
  /** The address of a v3 pool, or the ID of a v4 pool. */
  readonly id: Hex;
  readonly token: Address;
  /** WETH or USDG, or the zero address for ETH in v4. */
  readonly quoteToken: Address;
  readonly fee: number;
  readonly spacing: number;
  readonly hooks: Address;
  /** The token is token0, so that selling it makes the price fall. */
  readonly zeroForOne: boolean;
  readonly tick: number;
}
export interface PoolPlan {
  readonly token: Address;
  readonly quoteToken: Address;
  readonly fee: number;
  readonly spacing: number;
  readonly positions: readonly Position[];
  /** How many ticks the token is worth more than in other pools. */
  readonly dearer?: number;
}

export const keyOf = ({ token, quoteToken, fee, spacing, hooks, zeroForOne }: Omit<PoolRef, "kind" | "id">) => ({
  currency0: zeroForOne ? token : quoteToken,
  currency1: zeroForOne ? quoteToken : token,
  fee,
  tickSpacing: spacing,
  hooks,
});

/** The contracts of the test infrastructure that a market needs. */
export function infraOf({ wallets, chain }: OpsContext) {
  const owner = wallets.testInfra?.account.address.toLowerCase() as Address | undefined;
  if (!owner || chain.uniswap.usdg === null) throw new Error("There is no test infrastructure here");
  const at = (name: Parameters<typeof infraAddress>[1]) => infraAddress(owner, name);
  return {
    owner,
    helper: at("v3Helper"),
    liquidity: at("modifyLiquidity"),
    swap: at("swap"),
    deployer: at("deployer"),
    weth: chain.uniswap.weth,
    usdg: chain.uniswap.usdg,
  };
}

/** Plans tokens and pools in Uniswap's own contracts, and then builds them with the tokens of one test wallet. */
export class Market {
  readonly infra: ReturnType<typeof infraOf>;
  private readonly me: Address;
  private planned: Request[] = [];

  constructor(
    private readonly context: OpsContext,
    readonly wallet: Wallet,
  ) {
    this.infra = infraOf(context);
    this.me = wallet.account.address.toLowerCase() as Address;
  }

  /** Sends everything that was planned, in this order. */
  async build(): Promise<void> {
    const requests = this.planned;
    this.planned = [];
    await sendAll(this.context.client, this.wallet, requests);
  }
  plan(...requests: readonly Request[]): void {
    this.planned.push(...requests);
  }

  /** Turns some of the wallet's ETH into WETH that the routers may spend. */
  wrap(amount: bigint): void {
    const { weth } = this.infra;
    this.plan({ to: weth, data: encodeFunctionData({ abi: wethAbi }), value: amount, gas: GAS.simple });
    this.approve(weth);
  }
  usdg(amount: bigint): void {
    this.mint(this.infra.usdg, this.me, amount);
    this.approve(this.infra.usdg);
  }
  mint(token: Address, to: Address, amount: bigint): void {
    this.call(token, "mint", [to, amount]);
  }
  transfer(token: Address, to: Address, amount: bigint): void {
    this.call(token, "transfer", [to, amount]);
  }
  approve(token: Address, spenders = [this.infra.helper, this.infra.liquidity, this.infra.swap]): void {
    for (const spender of spenders) this.call(token, "approve", [spender, maxUint128]);
  }
  /** How a token with texts of its own answers from now on. */
  behave(token: Address, texts: Manners, balances: Manners): void {
    const args = [MANNERS.indexOf(texts), MANNERS.indexOf(balances)] as const;
    this.plan({ to: token, data: encodeFunctionData({ abi: rudeTokenAbi, args }), gas: GAS.simple });
  }
  private call(to: Address, functionName: "mint" | "transfer" | "approve", args: readonly [Address, bigint]): void {
    this.plan({ to, data: encodeFunctionData({ abi: testTokenAbi, functionName, args }), gas: GAS.simple });
  }

  /**
   * A new token whose whole supply belongs to the wallet. `side` puts its address before or after another one. With
   * texts of its own it's a `RudeToken`, which behaves until `behave` says otherwise.
   */
  token({
    supply,
    decimals = 18,
    side,
    rude,
  }: {
    readonly supply: bigint;
    readonly decimals?: number;
    readonly side?: readonly ["before" | "after", Address];
    readonly rude?: { readonly name: string; readonly symbol: string };
  }): Address {
    const { abi, bytecode } = readArtifact(this.context.env.CONTRACTS_DIR, rude ? "RudeToken" : "PlainToken");
    const args = rude ? [rude.name, rude.symbol] : ["Rehearsal Token", "REH", decimals];
    const code = encodeDeployData({ abi, bytecode, args });
    for (;;) {
      const salt = toHex(crypto.getRandomValues(new Uint8Array(32)));
      const from = this.infra.deployer;
      const address = getCreate2Address({ from, salt, bytecodeHash: keccak256(code) }).toLowerCase() as Address;
      if (side && (address < side[1] ? "before" : "after") !== side[0]) continue;
      const data = encodeFunctionData({ abi: deployerAbi, args: [salt, code] });
      this.plan({ to: from, data, gas: GAS.deploy });
      this.mint(address, this.me, supply);
      this.approve(address);
      return address;
    }
  }

  v3(plan: PoolPlan): PoolRef {
    const { v3Factory } = this.context.chain.uniswap;
    const pool = this.place(plan, ETH);
    const { currency0, currency1, fee } = keyOf(pool);
    const salt = keccak256(
      encodeAbiParameters(parseAbiParameters("address, address, uint24"), [currency0, currency1, fee]),
    );
    const code = readArtifact(this.context.env.CONTRACTS_DIR, "UniswapV3Pool").bytecode;
    const id = getCreate2Address({ from: v3Factory, salt, bytecodeHash: keccak256(code) }).toLowerCase() as Address;
    const args = [currency0, currency1, fee] as const;
    this.plan(
      {
        to: v3Factory,
        data: encodeFunctionData({ abi: v3AdminAbi, functionName: "createPool", args }),
        gas: GAS.createPool,
      },
      {
        to: id,
        data: encodeFunctionData({ abi: v3PoolAbi, args: [sqrtPriceAtTick(pool.tick)] }),
        gas: GAS.liquidity,
      },
      ...plan.positions.map((position) => {
        const { lower, upper, liquidity } = rangeOf(pool, position);
        const range = [id, lower, upper, liquidity] as const;
        return {
          to: this.infra.helper,
          data: encodeFunctionData({ abi: v3HelperAbi, functionName: "mint", args: range }),
          gas: GAS.liquidity,
        };
      }),
    );
    return { ...pool, kind: "v3", id };
  }

  v4(plan: PoolPlan & { readonly hooks?: Address }): PoolRef {
    const { poolManager } = this.context.chain.uniswap;
    const pool = this.place(plan, plan.hooks ?? ETH);
    const key = keyOf(pool);
    const args = [key, sqrtPriceAtTick(pool.tick)] as const;
    this.plan(
      {
        to: poolManager,
        data: encodeFunctionData({ abi: poolManagerAdminAbi, functionName: "initialize", args }),
        gas: GAS.liquidity,
      },
      ...plan.positions.map((position) => {
        const { lower, upper, liquidity } = rangeOf(pool, position);
        const change = { tickLower: lower, tickUpper: upper, liquidityDelta: liquidity, salt: toHex(0, { size: 32 }) };
        return {
          to: this.infra.liquidity,
          data: encodeFunctionData({ abi: liquidityAbi, args: [key, change, "0x"] }),
          gas: GAS.liquidity,
          ...(pool.quoteToken === ETH ? { value: ("quote" in position ? position.quote : 0n) + CHANGE } : {}),
        };
      }),
    );
    return { ...pool, kind: "v4", id: v4PoolId(key) };
  }

  /** A swap in a pool. `sell` sells the token, and otherwise buys it. It stops at `limit`, if there is one. */
  swap(pool: PoolRef, amount: bigint, { sell, limit }: { readonly sell: boolean; readonly limit?: bigint }): Request {
    const zeroForOne = sell === pool.zeroForOne;
    const end = limit ?? (zeroForOne ? END.falling : END.rising);
    if (pool.kind === "v3") {
      const args = [pool.id, zeroForOne, amount, end] as const;
      const data = encodeFunctionData({ abi: v3HelperAbi, functionName: "swap", args });
      return { to: this.infra.helper, data, gas: GAS.swap };
    }
    const params = { zeroForOne, amountSpecified: -amount, sqrtPriceLimitX96: end };
    const args = [keyOf(pool), params, { takeClaims: false, settleUsingBurn: false }, "0x"] as const;
    return {
      to: this.infra.swap,
      data: encodeFunctionData({ abi: v4SwapAbi, args }),
      gas: GAS.swap,
      ...(!sell && pool.quoteToken === ETH ? { value: amount } : {}),
    };
  }

  private place(plan: PoolPlan, hooks: Address): Omit<PoolRef, "kind" | "id"> {
    const { token, quoteToken, fee, spacing, dearer = 0 } = plan;
    const zeroForOne = token < quoteToken;
    // One token of 18 decimals costs 1e-9 ETH, or 0.001 USDG, which has 6 decimals.
    const base = quoteToken === this.infra.usdg ? 345_400 : 207_200;
    const tick = zeroForOne ? dearer - base : base - dearer;
    return { token, quoteToken, fee, spacing, hooks, zeroForOne, tick };
  }
}

/** The ticks and the liquidity of a position. */
export function rangeOf(
  { zeroForOne, tick, spacing }: Pick<PoolRef, "zeroForOne" | "tick" | "spacing">,
  position: Position,
): { lower: number; upper: number; liquidity: bigint } {
  const { from, to } = position;
  const align = (at: number) => Math.round(at / spacing) * spacing;
  const [lower, upper] = zeroForOne ? [align(tick - to), align(tick - from)] : [align(tick + from), align(tick + to)];
  const [low, high] = [sqrtPriceAtTick(lower), sqrtPriceAtTick(upper)];
  // Below the price a range holds only currency1, and above it only currency0.
  const inCurrency1 = "quote" in position ? zeroForOne : !zeroForOne;
  const amount = "quote" in position ? position.quote : position.tokens;
  const start = sqrtPriceAtTick(Math.max(lower, tick));
  const liquidity = inCurrency1
    ? (amount * Q96) / (sqrtPriceAtTick(Math.min(upper, tick)) - low)
    : (amount * start * high) / (Q96 * (high - start));
  return { lower, upper, liquidity };
}
