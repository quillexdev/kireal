import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { createRpc, ETH, erc20Abi, MAINNET, v3FactoryAbi } from "@kireal/chain";
import { contract, type FakeChain, nodeError } from "@kireal/chain/testing";
import { locks, reports, tokens, v4Pools } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import { type Address, vested } from "@kireal/engine";
import { HttpRequestError } from "viem";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { random } from "../../../engine/vectors/random.mjs";
import { headReader } from "./head.ts";
import { tokenSchema } from "./schemas.ts";
import {
  type App,
  address,
  BAD_REQUEST,
  erc20,
  HASHES,
  hash,
  lockRow,
  NOW,
  read,
  refusal,
  send,
  signed,
  stopClock,
  TOKEN,
  testApi,
  USDG,
  upper,
  vectorRow,
  WETH,
} from "./testing.ts";
import { tokenReader } from "./tokens.ts";

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
});
afterAll(() => database.close());
afterEach(() => void vi.useRealTimers());

const api = () => testApi(database.db);
const show = (app: App, token: string) => read(app, `/v1/tokens/${token}`, tokenSchema);
let used = 0x100;
const newAddress = () => address(used++);
/** A token that Kireal has already made a report about. */
async function known(changes: Partial<typeof tokens.$inferInsert> = {}): Promise<Address> {
  const token = { address: newAddress(), symbol: "OLD", name: "Old token", decimals: 9, ...changes };
  await database.db.insert(tokens).values(token);
  return token.address;
}
let pools = 0x9000;
const pool = (a: Address, b: Address): typeof v4Pools.$inferInsert => ({
  id: hash(pools++),
  currency0: a < b ? a : b,
  currency1: a < b ? b : a,
  fee: 3_000,
  tickSpacing: 60,
  hooks: ETH,
  blockNumber: 1n,
});
const NOTHING = {
  quotes: [],
  reports: { ETH: null, USDG: null },
  locks: { count: 0, active: 0, total: "0", vested: "0", released: "0" },
  unlocks: [],
  asOf: NOW,
};
const SLOW = {
  status: 503,
  code: "UPSTREAM_UNAVAILABLE",
  message: "The network is slow to answer. Try again in a moment.",
};

describe("a token", () => {
  it("is described by the database, or else by its contract", async () => {
    const { app, chain } = api();
    const old = await known();
    expect(await show(app, old)).toEqual({
      token: { address: old, symbol: "OLD", name: "Old token", decimals: 9 },
      ...NOTHING,
    });
    const fresh = `0x${"ab".repeat(20)}` as Address;
    chain.contracts.set(fresh, erc20("NEW", "New\u202e  token", 0));
    const token = { address: fresh, symbol: "NEW", name: "New token", decimals: 0 };
    expect((await show(app, fresh)).token).toEqual(token);
    expect((await show(app, upper(fresh))).token).toEqual(token);
    expect((await send(app, `/v1/tokens/${old}`)).headers.get("Cache-Control")).toBe("public, max-age=5");
  });

  it("isn't there, or can't be read", async () => {
    const passSeconds = stopClock();
    const { app, chain } = api();
    const missing = "There's no token at this address.";
    const token = await known({ status: "not_erc20", symbol: null, name: null, decimals: null });
    expect(await refusal(send(app, `/v1/tokens/${token}`))).toEqual({
      status: 404,
      code: "TOKEN_NOT_FOUND",
      message: missing,
    });
    chain.contracts.set(token, contract(erc20Abi, {}));
    passSeconds(15);
    expect(await refusal(send(app, `/v1/tokens/${token}`))).toEqual({
      status: 422,
      code: "NOT_ERC20",
      message: missing,
    });
    chain.contracts.set(token, erc20("BIG", "Big", 37));
    passSeconds(15);
    expect(await refusal(send(app, `/v1/tokens/${token}`))).toEqual({
      status: 422,
      code: "BAD_DECIMALS",
      message: "This token reports an unusual number of decimals, so we can't read it.",
    });
    // This is only remembered for a moment. A token can be deployed right after somebody asked for it.
    chain.contracts.set(token, erc20("OK", "Fine", 36));
    passSeconds(14);
    expect(await refusal(send(app, `/v1/tokens/${token}`))).toMatchObject({ code: "BAD_DECIMALS" });
    passSeconds(1);
    expect((await show(app, token)).token).toMatchObject({ symbol: "OK", decimals: 36 });
    for (const wrong of ["0x12", `${token}0`, token.slice(2), "WETH"]) {
      expect(await refusal(send(app, `/v1/tokens/${wrong}`)), wrong).toEqual(BAD_REQUEST);
    }
  });

  it("that nobody knows costs the node little, however often somebody asks", async () => {
    const { app, chain } = api();
    await show(app, await known());
    const before = chain.requests.length;
    const missing = newAddress();
    const answers = await Promise.all(Array.from({ length: 50 }, () => send(app, `/v1/tokens/${missing}`)));
    expect(new Set(answers.map(({ status }) => status))).toEqual(new Set([404]));
    // Whether there is a contract, and nothing else. The newest block is known already.
    expect(chain.requests.length - before).toBe(1);
  });

  it("can be looked up on the chain twenty times a minute, by everybody", async () => {
    const { app } = api();
    const old = await known();
    const visit = async (token: Address, visitor = "203.0.113.7", path = "/v1/tokens/") =>
      (await send(app, `${path}${token}`, { headers: { "X-Real-IP": visitor } })).status;
    for (let n = 0; n < 10; n++) expect(await visit(newAddress())).toBe(404);
    for (let n = 0; n < 10; n++) expect(await visit(newAddress(), "203.0.113.7", "/v1/search?q=")).toBe(200);
    expect([await visit(newAddress()), await visit(newAddress(), "203.0.113.7", "/v1/search?q=")]).toEqual([429, 429]);
    // What Kireal knows isn't limited like that, and neither are others.
    expect([await visit(old), await visit(newAddress(), "203.0.113.8")]).toEqual([200, 404]);
    const [token, path] = [newAddress(), "/v1/tokens/"];
    const headers = { "X-Real-IP": "203.0.113.7", ...signed("GET", `${path}${token}`) };
    expect((await send(app, `${path}${token}`, { headers })).status).toBe(404);
  });

  it("only counts as looked up if the chain has to be asked", async () => {
    const { app } = api();
    const visit = async (token: Address) =>
      (await send(app, `/v1/tokens/${token}`, { headers: { "X-Real-IP": "203.0.113.7" } })).status;
    const same = newAddress();
    // The first one asks the chain. Its answer is remembered for the others.
    for (let n = 0; n < 25; n++) expect(await visit(same)).toBe(404);
    for (let n = 0; n < 19; n++) expect(await visit(newAddress())).toBe(404);
    expect([await visit(newAddress()), await visit(same)]).toEqual([429, 404]);
  });

  it("has the report with the newest block for each asset, whenever it was stored", async () => {
    const { app } = api();
    await known({ address: TOKEN });
    const at = (blockNumber: bigint, minutesAgo: number) => ({
      blockNumber,
      createdAt: new Date(Date.now() - minutesAgo * 60_000),
    });
    await database.db
      .insert(reports)
      .values([vectorRow("S1", at(500n, 1)), vectorRow("S3", at(900n, 9)), vectorRow("S7", at(700n, 0))]);
    const { quotes, reports: newest } = await show(app, TOKEN);
    expect([quotes, newest.ETH?.hash, newest.USDG]).toEqual([["ETH"], HASHES.S3, null]);
    // What it says about itself comes from its files, which all have the same block here.
    expect(newest.ETH).toMatchObject({ blockNumber: "123456", quote: { asset: "ETH" }, sizes: { length: 8 } });
  });
});

describe("a node in trouble", () => {
  const troubles = {
    "that is busy": () => Promise.reject(nodeError(429, "Too Many Requests")),
    "that has lost its state": () => Promise.reject(nodeError(-32_000, "missing trie node")),
    "that is gone": () => Promise.reject(new HttpRequestError({ url: "http://node" })),
  };

  it.each(Object.entries(troubles))("%s only hides tokens that Kireal doesn't know", async (_, trouble) => {
    const { app, chain } = api();
    const [old, fresh] = [await known(), newAddress()];
    chain.contracts.set(fresh, erc20("NEW", "New"));
    await database.db.insert(v4Pools).values(pool(old, USDG));
    await database.db.insert(locks).values(lockRow(used, { token: old, startAt: NOW - 43_200 }));
    // The API reads the newest block when it starts.
    await show(app, await known());
    chain.before = trouble;
    const shown = await show(app, old);
    expect(shown).toMatchObject({ token: { symbol: "OLD" }, quotes: ["USDG"], locks: { count: 1, vested: "500" } });
    expect(await refusal(send(app, `/v1/tokens/${fresh}`))).toEqual(SLOW);
    chain.before = () => {};
    expect((await show(app, fresh)).token.symbol).toBe("NEW");
  });

  it("that never answers doesn't keep people from a token that Kireal knows", async () => {
    const { chain } = api();
    const old = await known();
    let hangs = false;
    const node = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      if (hangs) return;
      const { id, method, params } = JSON.parse(Buffer.concat(chunks).toString());
      const result = await chain.client.request({ method, params });
      response.setHeader("content-type", "application/json").end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    }).listen(0, "127.0.0.1");
    await once(node, "listening");
    // The same client as in main.ts.
    const client = createRpc([`http://127.0.0.1:${(node.address() as AddressInfo).port}`]);
    const head = headReader(client, async () => null);
    const reader = tokenReader({ db: database.db, client, head, chain: MAINNET });
    const { app } = testApi(database.db, { client, head, tokens: reader });
    await head();
    hangs = true;
    // Neither while the newest block is still known, nor afterwards.
    for (const pause of [0, 2_100]) {
      await sleep(pause);
      const answer = show(app, old).then(({ token }) => token.symbol);
      // After 2.5 seconds, the website's server goes on without it.
      const first = await Promise.race([answer, sleep(2_400, "too late", { ref: false })]);
      expect(first, `after ${pause} ms`).toBe("OLD");
    }
    node.closeAllConnections();
    node.close();
  });
});

describe("the assets that a token can be sold for", () => {
  /** Uniswap v3 with one pool for each of these pairs. */
  function putV3(chain: FakeChain, ...pairs: readonly (readonly [Address, Address, number])[]) {
    const names = new Set(pairs.map(([a, b, fee]) => [...[a, b].sort(), fee].join()));
    const getPool = (a: string, b: string, fee: number) =>
      names.has([...[a.toLowerCase(), b.toLowerCase()].sort(), fee].join()) ? address(0xdeadbeef) : ETH;
    chain.contracts.set(
      MAINNET.uniswap.v3Factory,
      contract(v3FactoryAbi, { getPool: getPool as never, feeAmountTickSpacing: () => 60 }),
    );
  }

  it("come from pools of Uniswap v3 and v4, and from earlier reports", async () => {
    const { app, chain } = api();
    // One is smaller than every other address, and one is larger, because pools sort their currencies.
    const low = await known({ address: address(1) });
    const high = await known({ address: `0x${"f".repeat(40)}` });
    const [viaWeth, inV3, inBoth, reported] = [await known(), await known(), await known(), await known()];
    putV3(chain, [inV3, USDG, 500], [inBoth, WETH, 10_000]);
    await database.db
      .insert(v4Pools)
      .values([pool(low, USDG), pool(high, ETH), pool(viaWeth, WETH), pool(inBoth, USDG), pool(ETH, USDG)]);
    // Its pools are gone, but not what they once paid.
    await database.db.insert(reports).values(vectorRow("S1", { hash: hash(1), token: reported, quote: "USDG" }));
    const quotesOf = async (token: Address) => (await show(app, token)).quotes;
    expect(await quotesOf(low)).toEqual(["USDG"]);
    expect(await quotesOf(high)).toEqual(["ETH"]);
    expect(await quotesOf(viaWeth)).toEqual(["ETH"]);
    expect(await quotesOf(inV3)).toEqual(["USDG"]);
    expect(await quotesOf(inBoth)).toEqual(["ETH", "USDG"]);
    expect(await quotesOf(reported)).toEqual(["USDG"]);
    expect(await quotesOf(await known())).toEqual([]);
  });

  it("never include the asset itself, for which every report is refused", async () => {
    const { app, chain } = api();
    putV3(chain, [WETH, USDG, 500]);
    await known({ address: WETH, symbol: "WETH", decimals: 18 });
    await known({ address: USDG, symbol: "USDG", decimals: 6 });
    await database.db.insert(v4Pools).values([pool(ETH, USDG), pool(WETH, USDG), pool(ETH, WETH)]);
    expect((await show(app, USDG)).quotes).toEqual(["ETH"]);
    expect((await show(app, WETH)).quotes).toEqual(["USDG"]);
  });
});

describe("the locks of a token", () => {
  const DAY = 86_400;
  const WINDOW = 90 * DAY;
  const at = (now: number) => {
    const { app, chain } = api();
    chain.timestamp = BigInt(now);
    return app;
  };

  it("are added up, and so is what vests on each day of the next 90", async () => {
    const r = random(90);
    let id = 1_000;
    for (let round = 0; round < 25; round++) {
      const token = await known();
      const today = NOW - (NOW % DAY) + r.int(0, 400) * DAY;
      const now = today + r.pick([0, 1, r.int(2, DAY - 2), DAY - 1]);
      const end = now + WINDOW;
      const midnight = (time: number) => time - (time % DAY);
      const rows = Array.from({ length: r.pick([1, 2, 30]) }, () => {
        let startAt = now + r.int(-365, r.pick([0, 30, 100, 3_650])) * DAY + r.int(0, DAY - 1);
        let duration = r.pick([3_600, r.int(3_600, 10 * DAY), r.int(3_600, 400 * DAY), 3_650 * DAY]);
        // Most people write dates and not times.
        if (r.chance(0.5)) {
          startAt = midnight(startAt);
          duration = Math.max(1, Math.round(duration / DAY)) * DAY;
        }
        const cliffAt = startAt + r.pick([0, duration, r.int(0, duration), midnight(r.int(0, duration))]);
        const total = r.chance(0.2) ? BigInt(r.int(1, 9)) : 1n + r.sized(200);
        const done = vested(total, BigInt(startAt), BigInt(cliffAt), BigInt(duration), BigInt(now));
        const released = r.pick([0n, done, r.below(done + 1n)]);
        return lockRow(id++, { token, startAt, cliffAt, duration, total, released });
      });
      await database.db.insert(locks).values(rows);
      const sum = (amount: (row: (typeof rows)[number]) => bigint) =>
        rows.reduce((total, row) => total + amount(row), 0n);
      const vestedBy = (time: number) =>
        sum((row) => vested(row.total, BigInt(row.startAt), BigInt(row.cliffAt), BigInt(row.duration), BigInt(time)));

      const unlocks: { day: number; amount: string }[] = [];
      for (let day = today; day <= end; day += DAY) {
        // From the second after the last one that counted, to the last second of the day.
        const amount = vestedBy(Math.min(day + DAY - 1, end)) - vestedBy(Math.max(day - 1, now));
        if (amount > 0n) unlocks.push({ day, amount: String(amount) });
      }
      const shown = await show(at(now), token);
      expect(shown.asOf).toBe(now);
      expect(shown.locks).toEqual({
        count: rows.length,
        active: rows.filter((row) => (row.released ?? 0n) < row.total).length,
        total: String(sum((row) => row.total)),
        vested: String(vestedBy(now)),
        released: String(sum((row) => row.released ?? 0n)),
      });
      expect(shown.unlocks, `round ${round}`).toEqual(unlocks);
    }
  });

  it("that end at midnight UTC vest on the day that begins then", async () => {
    const token = await known();
    const midnight = Date.UTC(2027, 1, 1) / 1000;
    // Everything at once, and a cliff after a third of the time.
    await database.db
      .insert(locks)
      .values([
        lockRow(1, { token, startAt: midnight - 3_600, cliffAt: midnight, duration: 3_600, total: 500n }),
        lockRow(2, { token, startAt: midnight - 100 * DAY, cliffAt: midnight, duration: 300 * DAY, total: 30n }),
      ]);
    const { unlocks } = await show(at(midnight - 5 * DAY + 3_600), token);
    expect(unlocks[0]).toEqual({ day: midnight, amount: "510" });
  });

  it("that end with the last second of the 90 days still count, and later ones don't", async () => {
    const midnight = Date.UTC(2027, 2, 1) / 1000;
    for (const now of [midnight, midnight + 1, midnight + DAY - 1]) {
      const token = await known();
      const last = now + WINDOW;
      await database.db
        .insert(locks)
        .values([
          lockRow(used, { token, startAt: last - 3_600, cliffAt: last, duration: 3_600, total: 5n }),
          lockRow(used + 10_000, { token, startAt: last - 3_600, cliffAt: last + 1, duration: 3_601, total: 7n }),
        ]);
      const { unlocks } = await show(at(now), token);
      expect(unlocks).toEqual([{ day: midnight + WINDOW, amount: "5" }]);
    }
  });

  it("are added up once for everybody who looks at the token", async () => {
    const { app } = api();
    const token = await known();
    await database.db.insert(locks).values(lockRow(used, { token }));
    const query = vi.spyOn(database.pool, "query");
    await Promise.all(Array.from({ length: 30 }, () => show(app, token)));
    const sums = query.mock.calls.filter(([statement]) => JSON.stringify(statement).includes("sum("));
    query.mockRestore();
    // One for the totals and one for the next 90 days.
    expect(sums).toHaveLength(2);
  });

  it("that belong to another token don't count", async () => {
    const [token, other] = [await known(), await known()];
    await database.db
      .insert(locks)
      .values([
        lockRow(11, { token, total: 100n, released: 100n, startAt: NOW - 2 * DAY }),
        lockRow(12, { token: other, total: 7n, startAt: NOW + 100 * DAY }),
      ]);
    const app = at(NOW);
    expect(await show(app, token)).toMatchObject({
      locks: { count: 1, active: 0, total: "100", vested: "100", released: "100" },
      unlocks: [],
    });
    // This one begins after the 90 days.
    expect(await show(app, other)).toMatchObject({
      locks: { count: 1, active: 1, total: "7", vested: "0", released: "0" },
      unlocks: [],
    });
  });
});
