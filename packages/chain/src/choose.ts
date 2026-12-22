import type { Hex } from "@kireal/engine";
import { inSteps } from "./steps.ts";

/** Why a pool isn't part of a report. */
export type SkipReason =
  /** It has more ticks than a snapshot may hold. */
  | "TOO_MANY_TICKS"
  /** The report already has as many pools as it may, and they pay more. */
  | "BEYOND_LIMIT"
  /** Nobody offers to buy there, at this price or at a lower one. */
  | "NO_LIQUIDITY"
  /** Its fee is the whole amount, so it never pays anything. */
  | "FULL_FEE"
  /** Its price is the lowest or the highest one that Uniswap allows. */
  | "EDGE_PRICE"
  /** It has a hook, and a sale of any size fails or doesn't get its money. */
  | "REFUSED";
export interface SkippedPool {
  readonly id: Hex;
  readonly reason: SkipReason;
}
export type Skip = (id: Hex, reason: SkipReason) => void;

export const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
export const byId = (a: { readonly id: Hex }, b: { readonly id: Hex }): number => byText(a.id, b.id);
const byAmount = (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0);

/** Keeps the pools with the largest `value`. Equal ones stay in the order of their IDs, so every source agrees. */
export async function largest<P extends { readonly id: Hex }>(
  pools: readonly P[],
  value: (pool: P) => bigint,
  count: number,
  skip: Skip,
): Promise<P[]> {
  if (pools.length <= count) return [...pools];
  const ranked = await inSteps(pools, (pool) => ({ pool, value: value(pool) }));
  ranked.sort((a, b) => byAmount(b.value, a.value) || byId(a.pool, b.pool));
  for (const { pool } of ranked.slice(count)) skip(pool.id, "BEYOND_LIMIT");
  return ranked.slice(0, count).map(({ pool }) => pool);
}
