// What the reporter's tests share: finished reports, made of the vectors in docs/04 section 11.
import { readFileSync } from "node:fs";
import type { SkipReason } from "@kireal/chain";
import { type Address, type Hex, keccak256, MAX_U256, parseResult, parseSnapshot } from "@kireal/engine";
import type { ReportMeta } from "@kireal/service-shared/report";
import type { FinishedReport, ReportRequest } from "./pipeline.ts";

export const TOKEN = `0x${"7".repeat(40)}` as Address;
export const OTHER = `0x${"9".repeat(40)}` as Address;
const ID = `0x${"4".repeat(64)}` as Hex;
export const ETH_REPORT: ReportRequest = { token: TOKEN, quote: "ETH" };
export const vector = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../../../engine/vectors/${name}`, import.meta.url)));

/** Every reason to leave out a pool, as the chain package knows them. */
const REASONS: Record<SkipReason, number> = {
  TOO_MANY_TICKS: 1,
  BEYOND_LIMIT: 2_000,
  NO_LIQUIDITY: 3,
  FULL_FEE: 4,
  EDGE_PRICE: 5,
  REFUSED: 6,
};
export const META: ReportMeta = {
  symbol: `"★"`,
  name: null,
  decimals: 18,
  blockHash: `0x${"ab".repeat(32)}`,
  sources: 2,
  v4Pools: [
    {
      id: ID,
      currency0: `0x${"0".repeat(40)}`,
      currency1: TOKEN,
      fee: 0x800000,
      tickSpacing: 32_767,
      hooks: `0x${"c8".repeat(20)}`,
    },
  ],
  skipped: Object.keys(REASONS).map((reason) => ({ id: OTHER, reason: reason as SkipReason })),
  skippedCounts: REASONS,
  // More than a JSON number can hold.
  v2: { pair: OTHER, reserve: String((1n << 112n) - 1n) },
  lockedUntil: 4_102_444_800,
  indexPercent: 100,
  engines: { a: "1.0.0", b: "1.0.0", level: "rust" },
  requests: 400,
  ms: { reading: 1, computing: 2, checking: 3, total: 6 },
};

/** A report made of a vector. Its first check has the largest amount there is, and its second one no amount. */
export function finished(id: string, meta: Partial<ReportMeta> = {}): FinishedReport {
  const [snapshotFile, resultFile] = [vector(`${id}.snapshot`), vector(`${id}.result`)];
  return {
    hash: keccak256(resultFile),
    snapshotFile,
    resultFile,
    snapshot: parseSnapshot(snapshotFile),
    data: parseResult(resultFile),
    check: {
      status: "partial",
      legs: [
        { bps: 10, pool: 0, result: "match", quoted: MAX_U256, reason: null },
        { bps: 10_000, pool: 7, result: "unavailable", quoted: null, reason: "more gas than a call may use" },
      ],
    },
    meta: { ...META, ...meta },
  };
}
