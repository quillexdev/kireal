export type Hex = `0x${string}`;
export type Address = Hex;

/** An initialized tick. `net` changes the pool's liquidity when the price crosses it upwards. */
export interface TickRow {
  readonly tick: number;
  readonly net: bigint;
}

/** One pool in the direction of a sale. Ticks ascend, and only those in that direction are present. */
export interface PoolState {
  readonly kind: "v3" | "v4";
  readonly id: Hex;
  /** True when the token being sold is token0, so that the price falls. */
  readonly zeroForOne: boolean;
  /** Square root of the price, Q64.96. */
  readonly sqrtPrice: bigint;
  readonly tick: number;
  readonly liquidity: bigint;
  /** The whole swap fee in hundredths of a basis point. */
  readonly fee: bigint;
  readonly spacing: number;
  readonly ticks: readonly TickRow[];
}

/** A pool whose hook can change a swap. It carries the quotes that Uniswap's quoter gave, by size in bps. */
export interface HookedPool {
  readonly id: Hex;
  readonly zeroForOne: boolean;
  readonly sqrtPrice: bigint;
  readonly quotes: ReadonlyMap<number, bigint>;
}

export type ExcludedReason = "burn" | "pool" | "lock";
export interface ExcludedRow {
  readonly address: Address;
  readonly reason: ExcludedReason;
  readonly amount: bigint;
}

/** Every input of a report. The file form is `kireal-snapshot,1`. */
export interface Snapshot {
  readonly chainId: bigint;
  readonly block: bigint;
  readonly timestamp: bigint;
  readonly token: { readonly address: Address; readonly decimals: number };
  readonly quote: { readonly address: Address; readonly decimals: number };
  readonly supply: bigint;
  readonly excluded: readonly ExcludedRow[];
  readonly pools: readonly PoolState[];
  readonly hooked: readonly HookedPool[];
}

export interface Step {
  readonly next: bigint;
  readonly amountIn: bigint;
  readonly amountOut: bigint;
  readonly fee: bigint;
}

export interface Leg {
  readonly used: bigint;
  readonly out: bigint;
}
/** One leg per pool, in the order of the pools. A pool that took nothing has zeros. */
export interface Route {
  readonly legs: readonly Leg[];
  readonly used: bigint;
  readonly out: bigint;
}

/** A launch curve with virtual reserves: `x` ETH and `y` tokens. `k` is x0 * y0 and never changes. */
export interface Curve {
  readonly x: bigint;
  readonly y: bigint;
  readonly k: bigint;
  readonly feeBps: bigint;
}
export interface CurveTrade {
  readonly x: bigint;
  readonly y: bigint;
  readonly fee: bigint;
  readonly out: bigint;
}

export interface ReportSize {
  readonly bps: number;
  readonly amount: bigint;
  readonly sold: bigint;
  readonly out: bigint;
  readonly faceValue: bigint;
  readonly legs: readonly { readonly pool: number; readonly sold: bigint; readonly out: bigint }[];
  readonly quotes: readonly { readonly hook: number; readonly out: bigint }[];
  readonly best: { readonly source: "engine" | "hook" | "none"; readonly index: number | null; readonly out: bigint };
}
/** A parsed `kireal-result,1` file. */
export interface ReportData {
  readonly snapshotHash: Hex;
  readonly sellable: bigint;
  readonly reference: { readonly kind: "pool" | "hook"; readonly index: number };
  readonly face: bigint;
  readonly sizes: readonly ReportSize[];
}

export interface Progress {
  readonly done: number;
  readonly total: number;
}
