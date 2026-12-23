import { gunzipSync, gzipSync, inflateSync } from "node:zlib";
import { anchors, reports } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import { type Address, computeReport, type Hex, keccak256, SIZES } from "@kireal/engine";
import type { ReportMeta, StoredLeg } from "@kireal/service-shared/report";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { z } from "zod";
import { historyPoint, pageOf, type Report, reportItem, reportSchema } from "./schemas.ts";
import {
  type App,
  address,
  BAD_REQUEST,
  HASHES,
  hash,
  linesOf,
  META,
  read,
  refusal,
  reportRow,
  send,
  TOKEN,
  testApi,
  upper,
  VECTORS,
  type VectorName,
  vector,
  vectorRow,
} from "./testing.ts";

let database: TestDatabase;
let app: App;
beforeAll(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
  ({ app } = testApi(database.db));
});
afterAll(() => database.close());

const id = (digit: string) => `0x${digit.repeat(64)}` as Hex;
const key = (digit: string, hooks: Address, fee: number, tickSpacing: number) => ({
  id: id(digit),
  currency0: address(0),
  currency1: TOKEN,
  fee,
  tickSpacing,
  hooks,
});
/** The last bits of a hook's address are its permissions. This one is only told about new liquidity. */
const HARMLESS: Address = `0x${"c".repeat(36)}0800`;
const SWAP_HOOK: Address = `0x${"c".repeat(36)}00c8`;
const DYNAMIC_FEE = 0x800000;
/** What is stored next to the files, where it matters. */
const METAS: Partial<Record<VectorName, Partial<ReportMeta>>> = {
  S2: {
    symbol: null,
    name: "<b>Two</b>",
    v4Pools: [key("2", HARMLESS, 10_000, 200)],
    sources: 1,
    skipped: [{ id: address(9), reason: "NO_LIQUIDITY" }],
    skippedCounts: { NO_LIQUIDITY: 1, BEYOND_LIMIT: 120 },
    v2: { pair: address(8), reserve: String(2n ** 100n) },
    lockedUntil: 1_900_000_000,
    indexPercent: 73,
    engines: { a: "1.0.0", b: "1.0.1", level: "rattle-safe" },
  },
  S4: { v4Pools: [key("4", SWAP_HOOK, DYNAMIC_FEE, 60)] },
  S5: { v4Pools: [key("4", SWAP_HOOK, 500, 10)] },
  S6: { v4Pools: [key("6", address(0), 3_997, 1)] },
};
const leg = (bps: number, pool: number, result: StoredLeg["result"]): StoredLeg => ({
  bps,
  pool,
  result,
  quoted: result === "unavailable" ? null : "1",
  reason: null,
});

const number = (text: string | undefined) => Number(text);
/** Everything that the two files of a report say, in the form of the API. */
function contentsOf(name: VectorName) {
  const snapshot = linesOf(`${name}.snapshot`);
  const result = linesOf(`${name}.result`);
  const about = (word: string, bps: string | undefined) => result(word).filter(([size]) => size === bps);
  const source = (text = "") =>
    text === "engine" || text === "none"
      ? { source: text, pool: null }
      : { source: "hook", pool: number(text.replace(/^h/, "")) };
  const [reference = ""] = result("reference")[0] ?? [];
  return {
    blockNumber: snapshot("block")[0]?.[0],
    blockTime: number(snapshot("block")[0]?.[1]),
    supply: snapshot("supply")[0]?.[0],
    snapshotHash: result("snapshot")[0]?.[0],
    sellable: result("sellable")[0]?.[0],
    face: result("face")[0]?.[0],
    reference: { kind: reference.startsWith("p") ? "pool" : "hook", index: number(reference.slice(1)) },
    excluded: snapshot("x").map(([address, reason, amount]) => ({ address, reason, amount })),
    pools: snapshot("p").map((row, index) => ({ index, kind: row[0], id: row[1], feePips: number(row[6]) })),
    hookedPools: snapshot("h").map(([id], index) => ({ index, id })),
    sizes: result("s").map(([bps, amount, sold, out, faceValue]) => {
      const [, best, most] = about("b", bps)[0] ?? [];
      return {
        bps: number(bps),
        amount,
        faceValue,
        engine: {
          sold,
          out,
          legs: about("l", bps).map(([, pool, sold, out]) => ({ pool: number(pool), sold, out })),
        },
        quotes: about("q", bps).map(([, hook, out]) => ({ pool: number(hook), out })),
        best: { ...source(best), out: most },
      };
    }),
  };
}
/** The square roots and the directions in a snapshot. Both currencies have 18 decimals in all vectors. */
const pricesOf = (name: VectorName) => {
  const line = linesOf(`${name}.snapshot`);
  return [
    ...line("p").map(([, , direction, sqrtPrice]) => ({ direction, sqrtPrice })),
    ...line("h").map(([, direction, sqrtPrice]) => ({ direction, sqrtPrice })),
  ].map(({ direction, sqrtPrice }) => {
    const [first, second] = [BigInt(sqrtPrice ?? "") ** 2n, 1n << 192n];
    const digits = String(direction === "1" ? (first * 10n ** 18n) / second : (second * 10n ** 18n) / first);
    return `${digits.slice(0, -18) || "0"}.${digits.slice(-18).padStart(18, "0")}`;
  });
};
const one = (hash: string) => read(app, `/v1/reports/${hash}`, reportSchema);

describe("a report", () => {
  beforeAll(async () => {
    await database.db.insert(reports).values(
      VECTORS.map((name) =>
        vectorRow(name, {
          meta: METAS[name] ?? {},
          createdAt: new Date(1_767_225_700_999),
          ...(name === "S2" && {
            chainCheck: "differs",
            checks: [
              leg(10, 1, "match"),
              leg(50, 0, "match"),
              leg(50, 1, "differs"),
              leg(100, 0, "unavailable"),
              leg(100, 1, "match"),
              leg(500, 0, "differs"),
              leg(500, 1, "unavailable"),
              // Nothing is known about the second pool here, and about the larger sizes nothing at all.
              leg(1_000, 0, "match"),
            ],
          }),
        }),
      ),
    );
  });

  it.each(VECTORS)("has every number of the files of %s", async (name) => {
    const report = await one(HASHES[name]);
    expect(report).toMatchObject(contentsOf(name));
    expect(report.sizes.map(({ bps }) => bps)).toEqual([10, 50, 100, 500, 1_000, 2_500, 5_000, 10_000]);
    expect([...report.pools, ...report.hookedPools].map(({ spotPrice }) => spotPrice)).toEqual(pricesOf(name));
    expect(report).toMatchObject({ hash: HASHES[name], quote: { asset: "ETH", decimals: 18 } });
    expect(report.snapshotBytes).toBe(vector(`${name}.snapshot`).length);
    expect(report.createdAt).toBe(1_767_225_700);
  });

  it("has what was stored next to its files", async () => {
    expect(await one(HASHES.S2)).toMatchObject({
      token: { address: TOKEN, symbol: null, name: "<b>Two</b>", decimals: 18 },
      blockHash: META.blockHash,
      lockedUntil: 1_900_000_000,
      chainCheck: "differs",
      sources: 1,
      skippedPools: [{ id: address(9), reason: "NO_LIQUIDITY" }],
      skippedCount: 121,
      v2: { pair: address(8), reserve: String(2n ** 100n) },
      v4IndexPercent: 73,
      engines: { a: "1.0.0", b: "1.0.1", level: "rattle-safe" },
      anchors: [],
      anchorCount: 0,
    });
    expect(await one(HASHES.S1)).toMatchObject({ lockedUntil: null, skippedPools: [], skippedCount: 0, v2: null });
  });

  it("says what a hook may do", async () => {
    const hooks = ({ pools }: Report) => pools.map(({ hook }) => hook);
    // A v3 pool has no hook. The one of the v4 pool can't change a swap.
    expect(hooks(await one(HASHES.S2))).toEqual([null, HARMLESS]);
    expect(hooks(await one(HASHES.S6))).toEqual([null]);
    const hooked = async (name: VectorName) => (await one(HASHES[name])).hookedPools;
    expect(await hooked("S4")).toMatchObject([{ hook: SWAP_HOOK, feePips: null, tickSpacing: 60 }]);
    expect(await hooked("S5")).toMatchObject([{ hook: SWAP_HOOK, feePips: 500, tickSpacing: 10 }]);
  });

  it("shows the check of each part of a sale, and the worst of them for the sale", async () => {
    const { sizes } = await one(HASHES.S2);
    expect(sizes.map(({ bps, check, engine }) => [bps, check, engine.legs.map((leg) => leg.check)])).toEqual([
      [10, "match", ["match"]],
      [50, "differs", ["match", "differs"]],
      [100, "unavailable", ["unavailable", "match"]],
      [500, "differs", ["differs", "unavailable"]],
      [1_000, "unavailable", ["match", "unavailable"]],
      [2_500, "unavailable", ["unavailable", "unavailable"]],
      [5_000, "unavailable", ["unavailable", "unavailable"]],
      [10_000, "unavailable", ["unavailable", "unavailable"]],
    ]);
    // The engine computed nothing in S4, so there was nothing to check.
    expect((await one(HASHES.S4)).sizes.map(({ check }) => check)).toEqual(Array(8).fill(null));
  });

  it("shows what Uniswap's quoter said about pools that pay nothing", async () => {
    // S1 without anybody who buys: its pool still has a price, but no liquidity behind it.
    const text = new TextDecoder().decode(vector("S1.snapshot"));
    const bought = ",1000000000000000000000,10000,200,1\ni,-887200,1000000000000000000000\nend,2\n";
    expect(text).toContain(bought);
    const snapshot = new TextEncoder().encode(text.replace(bought, ",0,10000,200,0\nend,1\n"));
    const { hash: reportHash, result } = computeReport(snapshot);
    await database.db.insert(reports).values(
      vectorRow("S1", {
        hash: reportHash,
        snapshotGzip: gzipSync(snapshot),
        resultGzip: gzipSync(result),
        checks: [...SIZES.map((bps) => leg(bps, 0, "match")).slice(0, 7), leg(10_000, 0, "differs")],
      }),
    );
    const { sizes } = await one(reportHash);
    expect(sizes.map(({ engine }) => engine)).toEqual(Array(8).fill({ sold: "0", out: "0", legs: [] }));
    expect(sizes.map(({ check }) => check)).toEqual([...Array(7).fill("match"), "differs"]);
  });

  it("has its oldest anchors, the first one first, and counts all of them", async () => {
    const at = 1_800_000_100;
    const anchor = (n: number, changes: Partial<typeof anchors.$inferInsert> = {}) => ({
      txHash: hash(1_000 - n),
      logIndex: 5,
      reportHash: HASHES.S3,
      token: TOKEN,
      byAddress: address(n),
      l2Block: 123_456n,
      first: false,
      blockNumber: 2_000n + BigInt(n),
      blockTime: new Date((at + n) * 1000),
      ...changes,
    });
    const shown = ({ byAddress, blockTime, txHash, first }: ReturnType<typeof anchor>) => ({
      by: byAddress,
      at: blockTime.getTime() / 1000,
      tx: txHash,
      first,
    });
    expect(await one(HASHES.S3)).toMatchObject({ anchors: [], anchorCount: 0 });
    // Two in one block, and even in one transaction.
    const first = anchor(1, { first: true, logIndex: 2 });
    const second = anchor(1, { byAddress: address(100), logIndex: 10 });
    const later = Array.from({ length: 23 }, (_, i) => anchor(i + 2));
    await database.db.insert(anchors).values([second, ...later.toReversed(), first]);
    await database.db.insert(anchors).values(anchor(0, { reportHash: HASHES.S5 }));
    // The report was already asked for, so this also shows that new anchors appear at once.
    const report = await one(HASHES.S3);
    expect(report.anchors).toEqual([first, second, ...later.slice(0, 18)].map(shown));
    expect(report.anchorCount).toBe(25);
    expect((await one(HASHES.S5)).anchorCount).toBe(1);
  });

  it("says what turned out to be wrong with it, also if somebody has just read it", async () => {
    const mine = eq(reports.hash, HASHES.S5);
    const before = await one(HASHES.S5);
    expect(before.correction).toBeNull();
    await database.db.update(reports).set({ correction: "Too high by up to 2%" }).where(mine);
    expect(await one(HASHES.S5)).toEqual({ ...before, correction: "Too high by up to 2%" });
    await database.db.update(reports).set({ correction: null }).where(mine);
    expect(await one(HASHES.S5)).toEqual(before);
  });

  it("shows a better check as soon as there is one, also if somebody has just read it", async () => {
    const again = hash(0xa6a1);
    await database.db.insert(reports).values(vectorRow("S1", { hash: again, chainCheck: "unavailable", checks: [] }));
    const checksOf = ({ chainCheck, sizes }: Report) => [chainCheck, new Set(sizes.map(({ check }) => check))];
    const before = await one(again);
    expect(checksOf(before)).toEqual(["unavailable", new Set(["unavailable"])]);
    const checks = SIZES.map((bps) => leg(bps, 0, "match"));
    await database.db.update(reports).set({ chainCheck: "match", checks }).where(eq(reports.hash, again));
    const after = await one(again);
    expect(checksOf(after)).toEqual(["match", new Set(["match"])]);
    const numbers = ({ sizes }: Report) => sizes.map(({ amount, best }) => [amount, best]);
    expect(numbers(after)).toEqual(numbers(before));
    await database.db.delete(reports).where(eq(reports.hash, again));
  });

  it("is found by its hash in capital letters too, but not by anything else", async () => {
    expect(await one(upper(HASHES.S1))).toEqual(await one(HASHES.S1));
    const missing = { status: 404, code: "REPORT_NOT_FOUND", message: "This report doesn't exist." };
    for (const part of ["", "/snapshot", "/result"]) {
      expect(await refusal(send(app, `/v1/reports/${hash(1)}${part}`))).toEqual(missing);
      for (const wrong of ["latest", HASHES.S1.slice(0, -1), `${HASHES.S1}0`, HASHES.S1.slice(2), id("g")]) {
        expect(await refusal(send(app, `/v1/reports/${wrong}${part}`))).toEqual(BAD_REQUEST);
      }
    }
  });

  it("is read once for everybody who opens the same link at the same moment", async () => {
    // Nobody has asked for this one yet, and reports that are gone aren't remembered.
    const later = hash(0x1a7e);
    expect(await refusal(send(app, `/v1/reports/${later}`))).toMatchObject({ code: "REPORT_NOT_FOUND" });
    await database.db.insert(reports).values(vectorRow("S1", { hash: later }));
    const query = vi.spyOn(database.pool, "query");
    const answers = await Promise.all(Array.from({ length: 30 }, () => one(later)));
    const reads = query.mock.calls.filter(([statement]) => JSON.stringify(statement).includes("snapshot_gzip"));
    query.mockRestore();
    expect(reads).toHaveLength(1);
    expect(new Set(answers.map(({ hash }) => hash))).toEqual(new Set([later]));
    await database.db.delete(reports).where(eq(reports.hash, later));
  });

  it("may only be kept for a moment, because somebody can anchor it", async () => {
    const response = await send(app, `/v1/reports/${HASHES.S1}`);
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=10");
  });
});

describe("the files of a report", () => {
  const bytesOf = async (response: Response) => new Uint8Array(await response.arrayBuffer());

  it.each(VECTORS)("are the stored bytes of %s, compressed or not", async (name) => {
    for (const part of ["snapshot", "result"] as const) {
      const path = `/v1/reports/${upper(HASHES[name])}/${part}`;
      const file = vector(`${name}.${part}`);
      const get = async (accepted?: string) => {
        const response = await send(app, path, {
          headers: accepted === undefined ? {} : { "Accept-Encoding": accepted },
        });
        expect(response.status).toBe(200);
        expect(response.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
        expect(response.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
        expect(response.headers.get("Vary")).toBe("Accept-Encoding");
        return { encoding: response.headers.get("Content-Encoding"), bytes: await bytesOf(response) };
      };
      for (const accepted of ["gzip", "gzip, deflate, br, zstd", "br;q=1.0, gzip;q=0.8", "gzip;q=0.01"]) {
        const { encoding, bytes } = await get(accepted);
        expect(encoding).toBe("gzip");
        expect(new Uint8Array(gunzipSync(bytes))).toEqual(file);
      }
      for (const accepted of [undefined, "", "identity", "br", "gzip;q=0", "gzip; q=0.0, identity"]) {
        expect(await get(accepted), `with ${accepted}`).toEqual({ encoding: null, bytes: file });
      }
      const deflated = await get("gzip;q=0, deflate");
      expect(deflated.encoding).toBe("deflate");
      expect(new Uint8Array(inflateSync(deflated.bytes))).toEqual(file);
      if (part === "result") expect(keccak256((await get()).bytes)).toBe(HASHES[name]);
      else expect(keccak256((await get()).bytes)).toBe(contentsOf(name).snapshotHash);
    }
  });
});

const list = pageOf(reportItem);
/** Follows the cursors to the end. */
async function pages(path: string, limit: number) {
  const found: z.infer<typeof reportItem>[][] = [];
  for (let cursor: string | null = ""; cursor !== null; ) {
    const page: z.infer<typeof list> = await read(app, `${path}&limit=${limit}${cursor && `&cursor=${cursor}`}`, list);
    found.push(page.items);
    cursor = page.nextCursor;
  }
  return found;
}

describe("the list of reports", () => {
  const LISTED = address(0x11);
  const at = (time: string) => sql`${`2026-01-02 03:04:05.${time}+00`}::timestamptz`;
  const wanted: Hex[] = [];
  beforeAll(async () => {
    // Many reports of the same microsecond, between some of the ones before and after.
    const rows = Array.from({ length: 160 }, (_, i) => ({
      ...reportRow(10_000 + ((i * 7919) % 9_973), { token: LISTED }),
      micros: i % 16 === 0 ? "123457" : i % 16 === 1 ? "123455" : "123456",
    }));
    for (const { micros, ...row } of rows) await database.db.insert(reports).values({ ...row, createdAt: at(micros) });
    const newestFirst = rows.toSorted((a, b) => (`${a.micros}${a.hash}` < `${b.micros}${b.hash}` ? 1 : -1));
    wanted.push(...newestFirst.map((row) => row.hash));
  });

  it.each([1, 7, 25, 80, 100])("has no gaps and no repeats in pages of %i", async (limit) => {
    const found = await pages(`/v1/reports?token=${LISTED}`, limit);
    expect(found.flat().map(({ hash }) => hash)).toEqual(wanted);
    // Every page is full, except for the last one. That one is never empty.
    expect(found.map((page) => page.length)).toEqual(
      Array.from({ length: Math.ceil(160 / limit) }, (_, i) => Math.min(limit, 160 - i * limit)),
    );
  });

  it("gives the same page again, whatever is new", async () => {
    const path = `/v1/reports?token=${LISTED}&limit=30`;
    const { nextCursor } = await read(app, path, list);
    const next = `${path}&cursor=${nextCursor}`;
    const before = await read(app, next, list);
    await database.db.insert(reports).values(reportRow(5, { token: LISTED, createdAt: new Date() }));
    expect(await read(app, next, list)).toEqual(before);
    expect((await read(app, path, list)).items[0]?.hash).toBe(hash(5));
    await database.db.delete(reports).where(eq(reports.hash, hash(5)));
  });

  it("has 25 reports in a page, or what was asked for", async () => {
    const path = `/v1/reports?token=${LISTED}`;
    expect((await read(app, path, list)).items).toHaveLength(25);
    expect((await read(app, `${path}&limit=1`, list)).items).toHaveLength(1);
    expect((await read(app, `${path}&limit=100`, list)).items).toHaveLength(100);
    for (const limit of ["0", "101", "-1", "1.5", "many", "", "1&limit=2"]) {
      expect(await refusal(send(app, `${path}&limit=${limit}`)), limit).toEqual(BAD_REQUEST);
    }
    expect((await send(app, path)).headers.get("Cache-Control")).toBe("public, max-age=10");
  });

  it("refuses a cursor that it didn't give", async () => {
    for (const cursor of [
      "",
      "1",
      hash(1),
      `-${hash(1)}`,
      `-1-${hash(1)}`,
      `1-${hash(1)}0`,
      `1-${upper(id("a"))}`,
      `1.5-${hash(1)}`,
      `${"9".repeat(18)}-${hash(1)}`,
      `1-${hash(1)}'--`,
      "x".repeat(201),
    ]) {
      const path = `/v1/reports?cursor=${encodeURIComponent(cursor)}`;
      expect(await refusal(send(app, path)), cursor).toEqual(BAD_REQUEST);
    }
    // The earliest and the latest time that still look like one.
    expect(await read(app, `/v1/reports?cursor=0-${hash(1)}`, list)).toEqual({ items: [], nextCursor: null });
    const last = await read(app, `/v1/reports?token=${LISTED}&limit=1&cursor=${"9".repeat(17)}-${hash(1)}`, list);
    expect(last.items[0]?.hash).toBe(wanted[0]);
  });

  it("can be about one token and one asset", async () => {
    const [mixed, other] = [`0x${"ab".repeat(20)}` as Address, address(0x13)];
    await database.db
      .insert(reports)
      .values([
        reportRow(1, { token: mixed, meta: { symbol: "MIX", name: null, decimals: 0 }, sellable: 2n ** 255n }),
        reportRow(2, { token: mixed, quote: "USDG", chainCheck: "partial", exitFull: 0n, exitFullKnown: false }),
        reportRow(3, { token: other, quote: "USDG", exitFull: 0n }),
      ]);
    const found = async (query: string) => (await read(app, `/v1/reports?${query}`, list)).items;
    const hashes = async (query: string) => (await found(query)).map((item) => item.hash);
    expect((await hashes(`token=${mixed}`)).toSorted()).toEqual([hash(1), hash(2)]);
    expect((await hashes(`token=${upper(mixed)}`)).toSorted()).toEqual([hash(1), hash(2)]);
    expect((await hashes("quote=USDG")).toSorted()).toEqual([hash(2), hash(3)]);
    expect(await hashes(`token=${mixed}&quote=USDG`)).toEqual([hash(2)]);
    expect(await hashes(`token=${other}&quote=ETH`)).toEqual([]);
    for (const query of [
      "token=0x12",
      `token=${mixed}0`,
      "quote=eth",
      "quote=",
      "quote=BTC",
      `token=${mixed}&token=${other}`,
    ]) {
      expect(await refusal(send(app, `/v1/reports?${query}`)), query).toEqual(BAD_REQUEST);
    }

    const [item] = await found(`token=${mixed}&quote=ETH`);
    expect(item).toMatchObject({
      token: { address: mixed, symbol: "MIX", name: null, decimals: 0 },
      quote: "ETH",
      blockNumber: "1",
      sellable: String(2n ** 255n),
      face: "100",
      exitFull: "50",
      chainCheck: "match",
      correction: null,
    });
    // Nobody could say what the whole supply gets, which isn't the same as nothing.
    expect(await found(`token=${mixed}&quote=USDG`)).toMatchObject([{ chainCheck: "partial", exitFull: null }]);
    expect(await found(`token=${other}`)).toMatchObject([{ exitFull: "0" }]);
  });
});

describe("the history of a token", () => {
  const points = z.object({ items: z.array(historyPoint) });
  const START = 1_700_000_000;
  let tokens = 0x5000;
  /** A token with a report at each of these times, in seconds after the first one. */
  async function tokenWith(times: readonly number[], changes: Parameters<typeof reportRow>[1] = {}) {
    const token = address(tokens++);
    const rows = times.map((time, i) =>
      reportRow(tokens * 100_000 + i, {
        token,
        blockNumber: BigInt(1_000 + time * 10),
        blockTime: START + time,
        face: BigInt(1_000 + i),
        exitFull: BigInt(i),
        ...changes,
      }),
    );
    for (let i = 0; i < rows.length; i += 1_000) await database.db.insert(reports).values(rows.slice(i, i + 1_000));
    return { token, rows };
  }
  const history = async (token: Address, quote = "ETH") => {
    const { items } = await read(app, `/v1/tokens/${upper(token)}/history?quote=${quote}`, points);
    return items;
  };
  const shown = (row: ReturnType<typeof reportRow> | undefined) =>
    row && {
      hash: row.hash,
      blockNumber: String(row.blockNumber),
      blockTime: row.blockTime,
      face: String(row.face),
      exitFull: String(row.exitFull),
      chainCheck: row.chainCheck,
      correction: null,
    };

  it("is empty, or one point, or every report while there are few", async () => {
    expect(await history(address(0x4fff))).toEqual([]);
    const single = await tokenWith([0]);
    expect(await history(single.token)).toEqual(single.rows.map(shown));
    const few = await tokenWith([0, 1, 60, 61, 3_600, 86_400, 86_401].map((time) => time * 1_000));
    expect((await history(few.token)).at(-1)).toEqual(shown(few.rows.at(-1)));
    const even = await tokenWith(Array.from({ length: 200 }, (_, i) => i * 600));
    expect(await history(even.token)).toEqual(even.rows.map(shown));
  });

  it("has a new report at once, although it isn't put together again before there is one", async () => {
    const { token, rows } = await tokenWith([0, 60]);
    const [first, second] = rows.map(shown);
    expect(await history(token)).toEqual([first, second]);
    await database.db.update(reports).set({ correction: "Too high" }).where(eq(reports.token, token));
    expect(await history(token)).toEqual([first, second]);

    const next = reportRow(tokens * 100_000 + 2, { token, blockNumber: 2_200n, blockTime: START + 120 });
    await database.db.insert(reports).values(next);
    const corrected = [first, second].map((point) => ({ ...point, correction: "Too high" }));
    expect(await history(token)).toEqual([...corrected, shown(next)]);
    // No browser keeps it either.
    const { headers } = await send(app, `/v1/tokens/${token}/history?quote=ETH`);
    expect(headers.get("Cache-Control")).toBe("no-cache");
  });

  it("belongs to one asset, and says when nobody knows what the supply gets", async () => {
    const { token, rows } = await tokenWith([0, 1_000]);
    const unknown = { exitFull: 0n, exitFullKnown: false, chainCheck: "differs", correction: "Too high" } as const;
    await database.db.insert(reports).values(reportRow(77, { token, quote: "USDG", blockTime: START, ...unknown }));
    expect(await history(token)).toEqual(rows.map(shown));
    const only = { hash: hash(77), blockNumber: "77", blockTime: START, face: "100", exitFull: null };
    expect(await history(token, "USDG")).toEqual([{ ...only, chainCheck: "differs", correction: "Too high" }]);
    for (const query of ["", "?quote=", "?quote=eth", "?quote=ETH&quote=USDG"]) {
      expect(await refusal(send(app, `/v1/tokens/${token}/history${query}`)), query).toEqual(BAD_REQUEST);
    }
    expect(await refusal(send(app, "/v1/tokens/0x12/history?quote=ETH"))).toEqual(BAD_REQUEST);
  });

  it("has at most 200 points, spread evenly over the time and not over the reports", async () => {
    // A report every ten minutes for a month, and then one every 30 seconds for a day.
    const DAY = 86_400;
    const slow = Array.from({ length: 30 * 144 }, (_, i) => i * 600);
    const fast = Array.from({ length: 2_880 }, (_, i) => 30 * DAY + i * 30);
    const { token, rows } = await tokenWith([...slow, ...fast]);
    const items = await history(token);
    expect(items.length).toBeLessThanOrEqual(200);
    const times = items.map(({ blockTime }) => blockTime);
    expect(times).toEqual(times.toSorted((a, b) => a - b));
    const gaps = times.slice(1).map((time, i) => time - (times[i] as number));
    const part = (31 * DAY) / 200;
    expect(Math.max(...gaps)).toBeLessThanOrEqual(2 * part);
    expect(items.at(-1)).toEqual(shown(rows.at(-1)));
    const all = new Map(rows.map((row) => [row.hash, shown(row)]));
    expect(items).toEqual(items.map(({ hash }) => all.get(hash)));
  });

  it("begins with the first report and ends with the newest", async () => {
    const { token, rows } = await tokenWith(Array.from({ length: 1_000 }, (_, i) => i * 60));
    const items = await history(token);
    expect([items[0], items.at(-1)]).toEqual([shown(rows[0]), shown(rows.at(-1))]);
  });

  it("doesn't take long, also while Postgres has no statistics about the token yet", async () => {
    const { token } = await tokenWith(Array.from({ length: 7_000 }, (_, i) => i * 60));
    const started = performance.now();
    expect(await history(token)).toHaveLength(200);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
