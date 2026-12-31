import { readdirSync, readFileSync } from "node:fs";
import {
  errorSchema,
  historyPoint,
  jobSchema,
  lockDetail,
  lockSchema,
  pageOf,
  reportItem,
  reportSchema,
  statsSchema,
  statusSchema,
  tokenRef,
  tokenSchema,
} from "@kireal/api/schemas";
import {
  computeReport,
  MATH_CALLS,
  nextBoundary,
  type PoolState,
  parseResult,
  parseSnapshot,
  SLICES,
  sell,
  sqrtPriceAtTick,
  swapStep,
} from "@kireal/engine";
import { locksAbi, mathAbi, reportsAbi } from "@kireal/engine/abi";
import { API_CODES } from "@kireal/engine/errors";
import { formatAmount, formatExact, formatRatio, spotPriceDecimal } from "@kireal/engine/format";
import { type Abi, parseAbi } from "viem";
import { describe, expect, it } from "vitest";
import { abiLines } from "../../components/docs/abi-lines";
import type { DocSlug } from ".";

// What the docs say, next to the code that they're about.

const REPO = new URL("../../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, REPO), "utf8");
const docs = (slug: DocSlug) => read(`apps/web/content/docs/${slug}.mdx`).replaceAll("&nbsp;", " ");
/** The parts that a text doesn't have. */
const missingIn = (text: string, parts: readonly string[]) => parts.filter((part) => !text.includes(part));
const code = (word: string) => `\`${word}\``;
const row = (...cells: readonly string[]) => `| ${cells.join(" | ")} |`;

describe("the worked example", () => {
  const text = docs("how-a-sale-is-computed");
  const bytes = new Uint8Array(readFileSync(new URL("engine/vectors/S2.snapshot", REPO)));
  const { pools, supply, excluded } = parseSnapshot(bytes);
  const { hash, result } = computeReport(bytes);
  const { sizes, sellable, face } = parseResult(result);
  const [a, b] = pools as readonly [PoolState, PoolState];

  const eth = (value: bigint, digits?: number) => formatAmount(value, 18, digits);
  const tokens = (value: bigint) => formatExact(value / 10n ** 18n, 0);
  /** In ETH, for a million tokens. */
  const price = ({ zeroForOne }: PoolState, sqrtPrice: bigint, digits?: number) =>
    eth(BigInt(spotPriceDecimal({ sqrtPrice, zeroForOne }, 18, 18, 24).replace(".", "")), digits);
  const both = (name: string, show: (pool: PoolState) => string) => row(name, show(a), show(b));

  /** Each stop of a sale in one pool, in the same loop as in the engine. */
  function stepsOf(pool: PoolState, amount: bigint) {
    let { sqrtPrice, tick, liquidity } = pool;
    const steps = [];
    for (let left = amount; left > 0n; ) {
      const boundary = nextBoundary(pool.ticks, tick, pool.spacing, pool.zeroForOne);
      const edge = sqrtPriceAtTick(boundary.tick);
      const { next, amountIn, amountOut, fee } = swapStep(sqrtPrice, edge, liquidity, left, pool.fee);
      steps.push({ sold: amountIn + fee, out: amountOut, price: next, liquidity });
      left -= amountIn + fee;
      sqrtPrice = next;
      liquidity += pool.zeroForOne ? -boundary.net : boundary.net;
      tick = pool.zeroForOne ? boundary.tick - 1 : boundary.tick;
    }
    return steps;
  }

  it("shows the token and its pools", () => {
    const reasons = { burn: "Burned", pool: "In the pools", lock: "Locked" };
    const change = (pool: PoolState) => {
      const [first, second] = stepsOf(pool, sellable).slice(pool === a ? 1 : 0);
      return { at: price(pool, first?.price ?? 0n), below: tokens(second?.liquidity ?? 0n) };
    };
    const parts = [
      row("Supply", tokens(supply)),
      ...excluded.map(({ reason, amount }) => row(reasons[reason], tokens(amount))),
      row("Sellable supply", tokens(sellable)),
      both("Uniswap version", ({ kind }) => kind),
      both("Fee", ({ fee }) => `${Number(fee) / 10_000}%`),
      both("Price of a million tokens", (pool) => `${price(pool, pool.sqrtPrice)} ETH`),
      both("Liquidity", ({ liquidity }) => tokens(liquidity)),
      both("Liquidity changes at a price of", (pool) => `${change(pool).at} ETH`),
      both("Liquidity below that price", (pool) => change(pool).below),
    ];
    expect(missingIn(text, parts)).toEqual([]);
  });

  it("follows the sale of everything", () => {
    const all = sizes.at(-1);
    const [legA, legB] = all?.legs ?? [];
    if (!all || !legA || !legB) throw new Error("S2 sells to both pools");
    const slice = sellable / SLICES;
    const table = (pool: PoolState, { sold, out }: { sold: bigint; out: bigint }) => {
      const steps = stepsOf(pool, sold);
      expect(steps.reduce((sum, step) => sum + step.out, 0n)).toBe(out);
      return [
        ...steps.map((step) => ` | ${tokens(step.sold)} | ${eth(step.out)} | ${price(pool, step.price)} |`),
        row("Together", tokens(sold), eth(out), "").replace("|  |", "| |"),
      ];
    };
    const parts = [
      `Pool A would pay ${eth(sell(a, sellable).out)} ETH and pool B ${eth(sell(b, sellable).out)} ETH.`,
      `650 million tokens × ${price(a, a.sqrtPrice, 8)} ETH for a million = ${eth(face)} ETH`,
      `${SLICES} equal slices, here of ${tokens(slice)} tokens`,
      `pool A would pay ${eth(sell(a, slice).out)} ETH and pool B ${eth(sell(b, slice).out)} ETH`,
      row("Slices", String(legA.sold / slice), String(legB.sold / slice)),
      row("Tokens", tokens(legA.sold), tokens(legB.sold)),
      ...table(a, legA),
      ...table(b, legB),
      `Exit value: ${eth(legA.out)} + ${eth(legB.out)} = ${eth(all.out)} ETH`,
      `Exit ratio: ${eth(all.out)} ÷ ${eth(face)} = ${formatRatio(all.out, face)}`,
      hash,
    ];
    expect(missingIn(text, parts)).toEqual([]);
  });

  it("has all eight sizes", () => {
    const rows = sizes.map(({ bps, amount, out, faceValue, legs }) => {
      const slices = pools.map((_, pool) => ((legs.find((leg) => leg.pool === pool)?.sold ?? 0n) * SLICES) / amount);
      const ratio = formatRatio(out, faceValue) ?? "";
      return row(`${bps / 100}%`, slices.join(" and "), eth(out), eth(faceValue), ratio);
    });
    expect(rows).toHaveLength(8);
    expect(missingIn(text, rows)).toEqual([]);
  });
});

describe("the page about the API", () => {
  const text = docs("api");
  /** What stands below each heading. */
  const parts = new Map(
    text.split(/^###? /m).map((part) => [part.slice(0, part.indexOf("\n")).replaceAll("`", ""), part] as const),
  );

  /** The part of a zod schema that this test needs. */
  interface Schema {
    readonly shape?: Readonly<Record<string, unknown>>;
    readonly element?: unknown;
    readonly innerType?: unknown;
    readonly options?: readonly unknown[];
    readonly entries?: Readonly<Record<string, string>>;
    readonly values?: readonly unknown[];
  }
  /** A schema, and all others inside it. */
  function within(schema: unknown): Schema[] {
    const { def } = schema as { readonly def: Schema };
    const { shape = {}, element, innerType, options = [] } = def;
    return [def, ...[...Object.values(shape), element, innerType, ...options].filter(Boolean).flatMap(within)];
  }

  const answers = [
    ["GET /v1/search", tokenRef],
    ["GET /v1/tokens/{address}", tokenSchema.omit({ reports: true })],
    ["GET /v1/tokens/{address}/history", historyPoint],
    ["GET /v1/jobs/{id}", jobSchema],
    ["GET /v1/reports", reportItem],
    ["GET /v1/reports/{hash}", reportSchema],
    ["GET /v1/locks", lockSchema],
    ["GET /v1/locks/{id}", lockDetail.pick({ events: true, eventCount: true })],
    ["GET /v1/status", statusSchema],
    ["GET /v1/stats", statsSchema],
    ["Pages of a list", pageOf(tokenRef).omit({ items: true })],
    ["Errors", errorSchema],
  ] as const;
  /** The fields that the part with this heading doesn't name. */
  function unexplained(name: string, fields: readonly string[]) {
    const words = new Set(parts.get(name)?.match(/(?<=[`"])\w+(?=[`"])/g));
    return fields.filter((field) => !words.has(field));
  }
  it.each(answers)("explains every field of %s", (name, schema) => {
    const fields = within(schema).flatMap(({ shape = {} }) => Object.keys(shape));
    expect(fields).not.toEqual([]);
    expect(unexplained(name, fields)).toEqual([]);
  });

  it("explains every field of GET /v1/config", () => {
    const [schema = ""] =
      /const configSchema.*?openapi\("Config"\)/s.exec(read("services/api/src/routes/config.ts")) ?? [];
    const fields = [...schema.matchAll(/(\w+): (?:z|address)\b/g)].map(([, field = ""]) => field);
    expect(fields.length).toBeGreaterThan(20);
    expect(unexplained("GET /v1/config", fields)).toEqual([]);
  });

  it("names every value of the fields that only have a few", () => {
    // Only the page Security says what the levels of the second engine mean.
    const values = answers
      .flatMap(([, schema]) => within(schema))
      .flatMap(({ entries = {}, values = [] }) => [...Object.values(entries), ...values.map(String)])
      .filter((value) => !/^(rust|rattle)/.test(value));
    expect(values).toContain("match");
    expect(missingIn(text, [...new Set(values)].map(code))).toEqual([]);
  });

  it("has every endpoint", () => {
    const routes = readdirSync(new URL("services/api/src/routes", REPO))
      .flatMap((name) => [...read(`services/api/src/routes/${name}`).matchAll(/method: "(\w+)",\s*path: "([^"]+)"/g)])
      .map(([, method = "", path]) => code(`${method.toUpperCase()} ${path}`));
    expect(routes.length).toBeGreaterThan(12);
    expect(missingIn(text, routes)).toEqual([]);
  });

  it("says in the words of the API itself which tokens a search finds", () => {
    const [, lines = ""] =
      /const searchRoute = .*?description:(.*?),\n {2}request:/s.exec(read("services/api/src/routes/tokens.ts")) ?? [];
    const words = [...lines.matchAll(/"([^"]*)"/g)].map(([, part]) => part).join("");
    expect(words).toContain("On mainnet it doesn't.");
    expect(parts.get("GET /v1/search")).toContain(words);
  });

  it("names the main site's limit for all reports of a day", () => {
    const [, most] =
      /REPORTS_PER_DAY_MAX: env === "rehearsal" \? "\d+" : "(\d+)"/.exec(read("scripts/variables.mjs")) ?? [];
    const limit = Number(most).toLocaleString("en-US");
    expect(parts.get("Limits")).toContain(`main site makes at most ${limit} reports a day`);
  });

  it("has every error with its status", () => {
    const errors = [...read("services/api/src/errors.ts").matchAll(/^ {2}([A-Z\d_]+): \[(\d+),/gm)];
    expect(errors.map(([, name]) => name).toSorted()).toEqual(API_CODES.toSorted());
    const rows = errors.map(([, name = "", status]) => `| ${code(name)} | ${status} |`);
    expect(missingIn(text, rows)).toEqual([]);
  });
});

describe("the other pages", () => {
  it("explain every command, option and formula of the command line tool", () => {
    const [, usage = ""] = /const USAGE = `(.*?)`;/s.exec(read("packages/cli/src/run.ts")) ?? [];
    const commands = [...usage.matchAll(/^ {2}kireal (\w+)/gm)].map(([, name]) => `main.js ${name} `);
    const options = [...new Set(usage.match(/--[a-z]+/g))].map((option) => `| ${code(option)} |`);
    expect(commands.length).toBeGreaterThan(3);
    expect(options.length).toBeGreaterThan(3);
    const formulas = MATH_CALLS.map(({ name }) => code(name));
    expect(missingIn(docs("command-line"), [...commands, ...options, ...formulas])).toEqual([]);
  });

  it("give the reasons for leaving out a pool in the words of a report", () => {
    const [, reasons = ""] =
      /const REASONS[^{]*\{(.*?)\n\};/s.exec(read("apps/web/components/report/left-out.tsx")) ?? [];
    const rows = [...reasons.matchAll(/^ {2}[A-Z_]+: "([^"]+)"/gm)].map(([, words]) => `| ${words} |`);
    expect(rows.length).toBeGreaterThan(4);
    expect(missingIn(docs("what-isnt-counted"), rows)).toEqual([]);
  });

  it("give the reasons for not counting tokens in the words of a report", () => {
    const reasons =
      read("apps/web/components/report/excluded.tsx").match(/"Burned"|"In the pools"|`Locked[^$]*/g) ?? [];
    const rows = reasons.map((words) => `| ${words.replaceAll(/["`]/g, "")}`);
    expect(rows).toHaveLength(3);
    expect(missingIn(docs("what-isnt-counted"), rows)).toEqual([]);
  });

  it("explain every kind of line in the two files of a report", () => {
    const files = readdirSync(new URL("engine/vectors", REPO)).filter((name) => /\.(snapshot|result)$/.test(name));
    const kinds = files.flatMap((name) => read(`engine/vectors/${name}`).match(/^[a-z-]+/gm) ?? []);
    const rows = [...new Set(kinds)].map((kind) => `| ${code(kind)} |`);
    expect(rows.length).toBeGreaterThan(15);
    expect(missingIn(docs("recompute"), rows)).toEqual([]);
  });

  it("explain every function of the contracts that hold or remember something", () => {
    const cells = docs("contracts").match(/^\| `[^|]+/gm) ?? [];
    const explained = cells.flatMap((cell) => cell.match(/(?<=`)\w+(?=`)/g) ?? []);
    const names = [...locksAbi, ...reportsAbi].flatMap((part) => (part.type === "function" ? part.name : []));
    // The names in capitals are constants.
    expect(explained.toSorted()).toEqual(names.filter((name) => !/^[A-Z_]+$/.test(name)).toSorted());
  });

  it.each<[string, Abi]>([
    ["KirealLocks", locksAbi],
    ["KirealMath", mathAbi],
    ["KirealReports", reportsAbi],
  ])("write the ABI of %s in a form that programs can read", (_, abi) => {
    expect(parseAbi(abiLines(abi) as readonly string[])).toEqual(abi);
  });
});
