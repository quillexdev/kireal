import type { Address, Hex } from "@kireal/engine";
import {
  bigint,
  bigserial,
  boolean,
  customType,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

// These tables have the same columns as migrations/*.sql, which is what creates them. A test compares the two.

/** Amounts are `numeric` in Postgres and always `bigint` here. */
const amount = (name: string) => numeric(name, { precision: 78, scale: 0, mode: "bigint" });
const block = (name: string) => bigint(name, { mode: "bigint" });
/** Unix seconds and lengths of time. The contract limits them to a few decades, so they fit in a number. */
const seconds = (name: string) => bigint(name, { mode: "number" });
const time = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const address = (name: string) => text(name).$type<Address>();
const hash = (name: string) => text(name).$type<Hex>();
const bytes = customType<{ data: Uint8Array; driverData: Buffer }>({
  dataType: () => "bytea",
  toDriver: (value) => Buffer.from(value.buffer, value.byteOffset, value.byteLength),
  fromDriver: (value) => new Uint8Array(value),
});

export const chainCursors = pgTable("chain_cursors", {
  stream: text("stream").primaryKey(),
  firstBlock: block("first_block").notNull(),
  nextBlock: block("next_block").notNull(),
  headBlock: block("head_block").notNull(),
  updatedAt: time("updated_at").notNull().defaultNow(),
  /** The contract that the rows are about. Null if an older version wrote the cursor. */
  address: address("address"),
});

export const tokens = pgTable("tokens", {
  address: address("address").primaryKey(),
  symbol: text("symbol"),
  name: text("name"),
  decimals: integer("decimals"),
  firstSeen: time("first_seen").notNull().defaultNow(),
  status: text("status").$type<"ok" | "not_erc20" | "bad_decimals">().notNull().default("ok"),
});

export const v4Pools = pgTable("v4_pools", {
  id: hash("id").primaryKey(),
  currency0: address("currency0").notNull(),
  currency1: address("currency1").notNull(),
  fee: integer("fee").notNull(),
  tickSpacing: integer("tick_spacing").notNull(),
  hooks: address("hooks").notNull(),
  blockNumber: block("block_number").notNull(),
});

export type ChainCheck = "match" | "differs" | "partial" | "quoted" | "unavailable";
export const reports = pgTable("reports", {
  hash: hash("hash").primaryKey(),
  token: address("token").notNull(),
  quote: text("quote").$type<"ETH" | "USDG">().notNull(),
  blockNumber: block("block_number").notNull(),
  blockTime: seconds("block_time").notNull(),
  snapshotHash: hash("snapshot_hash").notNull(),
  snapshotGzip: bytes("snapshot_gzip").notNull(),
  resultGzip: bytes("result_gzip").notNull(),
  rawBytes: integer("raw_bytes").notNull(),
  sellable: amount("sellable").notNull(),
  face: amount("face").notNull(),
  exitFull: amount("exit_full").notNull(),
  exitFullKnown: boolean("exit_full_known").notNull(),
  chainCheck: text("chain_check").$type<ChainCheck>().notNull(),
  checks: jsonb("checks").notNull(),
  meta: jsonb("meta").notNull(),
  createdAt: time("created_at").notNull().defaultNow(),
  /** What turned out to be wrong with it. It's the only thing about a report that people write. */
  correction: text("correction"),
});

export const reportFailures = pgTable("report_failures", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  token: address("token").notNull(),
  quote: text("quote").$type<"ETH" | "USDG">().notNull(),
  code: text("code").notNull(),
  detail: jsonb("detail").notNull(),
  at: time("at").notNull().defaultNow(),
});

/** How far a running report has come. */
export const reportStages = pgTable("report_stages", {
  jobId: uuid("job_id").primaryKey(),
  stage: text("stage").$type<"reading" | "computing" | "checking">().notNull(),
  blockNumber: block("block_number"),
  at: time("at").notNull().defaultNow(),
});

export const locks = pgTable("locks", {
  id: block("id").primaryKey(),
  token: address("token").notNull(),
  creator: address("creator").notNull(),
  beneficiary: address("beneficiary").notNull(),
  pendingBeneficiary: address("pending_beneficiary"),
  total: amount("total").notNull(),
  released: amount("released").notNull().default(0n),
  startAt: seconds("start_at").notNull(),
  cliffAt: seconds("cliff_at").notNull(),
  duration: seconds("duration").notNull(),
  transferable: boolean("transferable").notNull(),
  createdTx: hash("created_tx").notNull(),
  createdBlock: block("created_block").notNull(),
  createdAt: time("created_at").notNull(),
});

export type LockEventKind = "created" | "released" | "offered" | "transferred";
export const lockEvents = pgTable(
  "lock_events",
  {
    txHash: hash("tx_hash").notNull(),
    logIndex: integer("log_index").notNull(),
    lockId: block("lock_id").notNull(),
    kind: text("kind").$type<LockEventKind>().notNull(),
    account: address("account").notNull(),
    amount: amount("amount"),
    blockNumber: block("block_number").notNull(),
    blockTime: time("block_time").notNull(),
  },
  (t) => [primaryKey({ columns: [t.txHash, t.logIndex] })],
);

export const anchors = pgTable(
  "anchors",
  {
    txHash: hash("tx_hash").notNull(),
    logIndex: integer("log_index").notNull(),
    reportHash: hash("report_hash").notNull(),
    token: address("token").notNull(),
    byAddress: address("by_address").notNull(),
    /** Whatever the caller says, and that can be more than fits into a bigint. */
    l2Block: numeric("l2_block", { precision: 20, scale: 0, mode: "bigint" }).notNull(),
    first: boolean("first").notNull(),
    blockNumber: block("block_number").notNull(),
    blockTime: time("block_time").notNull(),
  },
  (t) => [primaryKey({ columns: [t.txHash, t.logIndex] })],
);

export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: time("updated_at").notNull().defaultNow(),
});

export const launchSteps = pgTable("launch_steps", {
  id: text("id").primaryKey(),
  state: text("state").notNull(),
  attempt: integer("attempt").notNull().default(0),
  detail: jsonb("detail").notNull().default({}),
  startedAt: time("started_at"),
  finishedAt: time("finished_at"),
});

export const opsRuns = pgTable("ops_runs", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  command: text("command").notNull(),
  commit: text("commit").notNull(),
  passed: boolean("passed"),
  summary: jsonb("summary").notNull().default({}),
  startedAt: time("started_at").notNull().defaultNow(),
  finishedAt: time("finished_at"),
});

export const alarms = pgTable("alarms", {
  name: text("name").primaryKey(),
  level: text("level").$type<"critical" | "high" | "medium">().notNull(),
  times: integer("times").notNull(),
  detail: jsonb("detail").notNull(),
  firstAt: time("first_at").notNull().defaultNow(),
  lastAt: time("last_at").notNull().defaultNow(),
});

/** When each alarm last went to the webhook, by what it was about. */
export const alarmMessages = pgTable(
  "alarm_messages",
  {
    name: text("name").notNull(),
    about: text("about").notNull(),
    sentAt: time("sent_at").notNull().defaultNow(),
    /** The text, until the webhook has taken it. */
    unsent: text("unsent"),
  },
  (table) => [primaryKey({ columns: [table.name, table.about] })],
);

export const heartbeats = pgTable("heartbeats", {
  service: text("service").primaryKey(),
  version: text("version").notNull(),
  detail: jsonb("detail").notNull(),
  at: time("at").notNull(),
});
