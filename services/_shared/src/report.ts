import { z } from "zod";

// What the database keeps about a report next to its two files. The reporter writes it, and the API reads it.

const address = z.string().regex(/^0x[0-9a-f]{40}$/);
const hash = z.string().regex(/^0x[0-9a-f]{64}$/);
const amount = z.string().regex(/^\d+$/);

export const SKIP_REASONS = ["TOO_MANY_TICKS", "BEYOND_LIMIT", "NO_LIQUIDITY", "FULL_FEE", "EDGE_PRICE"] as const;
export const reportMeta = z.object({
  /** The token's own words, already cleaned. */
  symbol: z.string().nullable(),
  name: z.string().nullable(),
  blockHash: hash,
  /** How many sources gave exactly these inputs. */
  sources: z.union([z.literal(1), z.literal(2)]),
  /** The keys of the v4 pools in the snapshot. */
  v4Pools: z.array(
    z.object({
      id: hash,
      currency0: address,
      currency1: address,
      fee: z.int(),
      tickSpacing: z.int(),
      hooks: address,
    }),
  ),
  /** At most 100 of the pools that were left out. */
  skipped: z.array(z.object({ id: z.string(), reason: z.enum(SKIP_REASONS) })),
  skippedCounts: z.partialRecord(z.enum(SKIP_REASONS), z.int()),
  v2: z.object({ pair: address, reserve: amount }).nullable(),
  /** How much of the chain's history had been searched for v4 pools. */
  indexPercent: z.int().min(0).max(100),
  engines: z.object({ a: z.string(), b: z.string(), level: z.enum(["rust", "rattle-safe", "rattle-proved"]) }),
  requests: z.int(),
  ms: z.object({ reading: z.int(), computing: z.int(), checking: z.int(), total: z.int() }),
});
export type ReportMeta = z.infer<typeof reportMeta>;

export const checkedLeg = z.object({
  bps: z.int(),
  pool: z.int(),
  result: z.enum(["match", "differs", "unavailable"]),
  quoted: amount.nullable(),
  reason: z.string().nullable(),
});
export type StoredLeg = z.infer<typeof checkedLeg>;
