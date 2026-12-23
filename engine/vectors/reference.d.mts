export class EngineError extends Error {
  readonly code: string;
}
export function run(text: string): { result: string; hash: `0x${string}` };
export function sqrtPriceAtTick(tick: number): bigint;
export function tickAtSqrtPrice(sqrtPrice: bigint): number;
/** One pool, one sale. The pools of this engine have the same form as those of `packages/engine`. */
export function sell<Pool>(pool: Pool, amountIn: bigint): { used: bigint; out: bigint; state: Pool };
