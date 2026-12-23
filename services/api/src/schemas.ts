import { z } from "@hono/zod-openapi";
import { type Address, API_CODES, type Hex } from "@kireal/engine";
import { SKIP_REASONS } from "@kireal/service-shared/report";

// The shapes of everything that the API answers (docs/07 section 3). The website uses the types, the acceptance suites
// check every answer against the schemas, and /v1/openapi.json is made from them.

const hex = <T extends Hex>(digits: number, example: string) =>
  z
    .string()
    .regex(new RegExp(`^0x[0-9a-f]{${digits}}$`))
    .openapi({ example }) as unknown as z.ZodType<T, T>;
export const address = hex<Address>(40, "0x5fc5360d0400a0fd4f2af552add042d716f1d168");
export const hash = hex<Hex>(64, `0x${"ab".repeat(32)}`);
export const amount = z
  .string()
  .regex(/^\d+$/)
  .openapi({ description: "A whole number in the smallest unit of the asset", example: "1000000000000000000" });
export const seconds = z.int().openapi({ description: "Unix time in seconds", example: 1_798_000_000 });
export const asset = z.enum(["ETH", "USDG"]);
const words = z.string().nullable().openapi({
  description: "Written by whoever made the token. Show it as plain text, together with the address.",
});
const correction = z.string().nullable().openapi({
  description: "What turned out to be wrong with this report, in Kireal's words. Null if nothing is known to be.",
});

export const errorSchema = z
  .object({ error: z.object({ code: z.enum(API_CODES), message: z.string(), requestId: z.string() }) })
  .openapi("Error");

export const tokenRef = z
  .object({
    address,
    symbol: words,
    name: words,
    decimals: z.int().nullable().openapi({ description: "Null until Kireal has read the token." }),
  })
  .openapi("TokenRef");
export type TokenRef = z.infer<typeof tokenRef>;

export const chainCheck = z.enum(["match", "differs", "partial", "quoted", "unavailable"]).openapi({
  description:
    "What Uniswap's quoter says about the engine's numbers. quoted: every pool has a hook, so all numbers are its own. If the same report is made again, partial and unavailable can be replaced by a better answer.",
});
export const legCheck = z.enum(["match", "differs", "unavailable"]);

export const anchorSchema = z
  .object({
    by: address,
    at: seconds,
    tx: hash,
    first: z.boolean().openapi({ description: "The first anchor of this report in the contract" }),
  })
  .openapi("Anchor");

const v4Key = z.object({ hook: address, feePips: z.int().nullable(), tickSpacing: z.int() });
export const reportSchema = z
  .object({
    hash,
    snapshotHash: hash,
    token: tokenRef.extend({ decimals: z.int() }),
    quote: z.object({ asset, decimals: z.int() }),
    blockNumber: z.string(),
    blockHash: hash,
    blockTime: seconds,
    supply: amount,
    sellable: amount.openapi({ description: "The supply without burned, pooled and locked tokens" }),
    face: amount.openapi({ description: "The sellable supply at the current price, in the quote asset" }),
    reference: z
      .object({ kind: z.enum(["pool", "hook"]), index: z.int() })
      .openapi({ description: "The pool whose price gives the face value" }),
    excluded: z.array(z.object({ address, reason: z.enum(["burn", "pool", "lock"]), amount })),
    lockedUntil: seconds
      .nullable()
      .openapi({ description: "When the last token in Kireal's locks vests. Null if none was locked." }),
    pools: z.array(
      z.object({
        index: z.int(),
        kind: z.enum(["v3", "v4"]),
        id: z.string().openapi({ description: "The address of a v3 pool, or the ID of a v4 pool" }),
        feePips: z.int().openapi({ description: "The whole swap fee in hundredths of a basis point" }),
        spotPrice: z.string().openapi({ description: "One token in the quote asset, for display only" }),
        hook: address.nullable().openapi({ description: "A hook that can't change what a swap pays, if there is one" }),
      }),
    ),
    hookedPools: z.array(z.object({ index: z.int(), id: hash, spotPrice: z.string() }).extend(v4Key.shape)).openapi({
      description:
        "Pools whose hook can change or refuse a swap. Their numbers come from Uniswap's quoter, and spotPrice is the best price that one of these sales got.",
    }),
    sizes: z.array(
      z.object({
        bps: z.int().openapi({ description: "The size of the sale in basis points of the sellable supply" }),
        amount,
        faceValue: amount,
        engine: z.object({
          sold: amount,
          out: amount,
          legs: z.array(z.object({ pool: z.int(), sold: amount, out: amount, check: legCheck })),
        }),
        quotes: z.array(z.object({ pool: z.int(), out: amount })),
        best: z.object({ source: z.enum(["engine", "hook", "none"]), pool: z.int().nullable(), out: amount }),
        check: legCheck.nullable().openapi({
          description:
            "The worst check of its legs. Without legs, whether Uniswap's quoter agrees that no pool pays anything. Null if every pool has a hook.",
        }),
      }),
    ),
    chainCheck,
    sources: z.union([z.literal(1), z.literal(2)]),
    v4Pools: z
      .array(
        z.object({
          id: hash,
          currency0: address,
          currency1: address,
          fee: z.int(),
          tickSpacing: z.int(),
          hooks: address,
        }),
      )
      .openapi({ description: "What identifies this report's v4 pools, for anyone who wants to read them again" }),
    skippedPools: z
      .array(z.object({ id: z.string(), reason: z.enum(SKIP_REASONS) }))
      .openapi({ description: "Pools that weren't used, at most 100 of them" }),
    skippedCount: z.int(),
    v2: z
      .object({ pair: address, reserve: amount })
      .nullable()
      .openapi({ description: "The token's Uniswap v2 pair, which reports don't cover, and what it holds" }),
    v4IndexPercent: z.int().openapi({ description: "How much of the chain had been searched for v4 pools" }),
    engines: z.object({ a: z.string(), b: z.string(), level: z.enum(["rust", "rattle-safe", "rattle-proved"]) }),
    snapshotBytes: z.int().openapi({ description: "The size of the snapshot before compression" }),
    createdAt: seconds,
    correction,
    anchors: z.array(anchorSchema).openapi({ description: "The oldest 20" }),
    anchorCount: z.int(),
  })
  .openapi("Report");
export type Report = z.infer<typeof reportSchema>;

export const reportItem = z
  .object({
    hash,
    token: tokenRef.extend({ decimals: z.int() }),
    quote: asset,
    blockNumber: z.string(),
    blockTime: seconds,
    sellable: amount,
    face: amount,
    exitFull: amount.nullable().openapi({ description: "What the whole sellable supply gets. Null if nobody knows." }),
    chainCheck,
    correction,
    createdAt: seconds,
  })
  .openapi("ReportItem");
export type ReportItem = z.infer<typeof reportItem>;

export const historyPoint = z
  .object({
    hash,
    blockNumber: z.string(),
    blockTime: seconds,
    face: amount,
    exitFull: amount.nullable(),
    chainCheck,
    correction,
  })
  .openapi("HistoryPoint");
export type HistoryPoint = z.infer<typeof historyPoint>;

export const jobSchema = z
  .object({
    id: z.string(),
    state: z.enum(["queued", "reading", "computing", "checking", "done", "failed"]),
    blockNumber: z.string().nullable(),
    hash: hash.nullable(),
    error: z
      .object({
        code: z.enum(API_CODES),
        message: z.string(),
        v2Pair: address
          .nullable()
          .openapi({ description: "With NO_POOLS: the token's Uniswap v2 pair, if it has one" }),
      })
      .nullable(),
  })
  .openapi("Job");
export type Job = z.infer<typeof jobSchema>;

export const lockSchema = z
  .object({
    id: z.string(),
    token: tokenRef,
    creator: address,
    beneficiary: address,
    pendingBeneficiary: address.nullable().openapi({ description: "Who the lock has been offered to" }),
    total: amount,
    released: amount,
    vested: amount.openapi({ description: "Vested at `asOf`, whether it was released or not" }),
    start: seconds,
    cliff: seconds,
    duration: z.int(),
    end: seconds,
    transferable: z.boolean(),
    createdAt: seconds,
    createdTx: hash,
    asOf: seconds.openapi({ description: "The time of the newest block" }),
  })
  .openapi("Lock");
export type Lock = z.infer<typeof lockSchema>;
export const lockDetail = lockSchema
  .extend({
    events: z
      .array(
        z.object({
          kind: z.enum(["created", "released", "offered", "transferred"]),
          account: address.openapi({ description: "The beneficiary, or who the lock was offered to" }),
          amount: amount.nullable(),
          tx: hash,
          at: seconds,
        }),
      )
      .openapi({ description: "The newest 100, newest first" }),
    eventCount: z.int().openapi({ description: "How many events there are. Nobody counts beyond 10,000" }),
  })
  .openapi("LockDetail");
export type LockDetail = z.infer<typeof lockDetail>;

export const tokenSchema = z
  .object({
    token: tokenRef.extend({ decimals: z.int() }),
    quotes: z.array(asset).openapi({ description: "The assets that a Uniswap v3 or v4 pool pays for this token" }),
    reports: z
      // nullable() would ask for an object even where there is none.
      .object({ ETH: z.union([reportSchema, z.null()]), USDG: z.union([reportSchema, z.null()]) })
      .openapi({ description: "The newest report for each asset" }),
    locks: z.object({ count: z.int(), active: z.int(), total: amount, vested: amount, released: amount }),
    unlocks: z
      .array(z.object({ day: seconds, amount }))
      .openapi({ description: "What vests on each UTC day of the next 90 days. Days without anything are left out." }),
    asOf: seconds,
  })
  .openapi("Token");
export type Token = z.infer<typeof tokenSchema>;

export const statsSchema = z.object({ reports: z.int(), tokens: z.int(), activeLocks: z.int() }).openapi("Stats");

const state = z.enum(["ok", "delayed", "down"]);
export const verdictSchema = z
  .object({
    level: z.enum(["rust", "rattle-safe", "rattle-proved"]),
    version: z.string(),
    engineSha256: z.string(),
    sourceCommit: z.string(),
    rattleCommit: z.string().nullable(),
    axioms: z.array(z.string()),
    provedAt: z.string().nullable(),
    testedAt: z.string(),
    properties: z.array(
      z.object({
        id: z.string(),
        statement: z.string(),
        status: z.enum(["proved", "tested"]),
        evidence: z.string(),
      }),
    ),
  })
  .openapi("Verdict");
export const statusSchema = z
  .object({
    overall: z.enum(["operational", "delayed", "down"]),
    chainId: z.int(),
    latestBlock: z.string().nullable(),
    services: z.array(
      z.object({
        name: z.enum(["api", "indexer", "reporter"]),
        state,
        lastSeen: seconds.nullable(),
        version: z.string().nullable(),
      }),
    ),
    v4IndexPercent: z.int().nullable(),
    engine: verdictSchema,
    last24h: z
      .object({
        reports: z.int(),
        medianSeconds: z.number().nullable(),
        checksMatched: z.int(),
        checksRun: z.int(),
        failed: z.int(),
      })
      .nullable()
      .openapi({ description: "Null while the database can't be read" }),
    recompute: z
      .object({ matched: z.int(), run: z.int() })
      .nullable()
      .openapi({ description: "Old reports that were computed again in the last 30 days" }),
  })
  .openapi("Status");
export type Status = z.infer<typeof statusSchema>;

/** A page of a list. */
export const pageOf = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), nextCursor: z.string().nullable() });
