import { once } from "node:events";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { inspect } from "node:util";
import { type FoundToken, searchExplorer } from "@kireal/chain";
import { nodeError } from "@kireal/chain/testing";
import { reports, tokens } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import type { Address } from "@kireal/engine";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { documentSchema } from "./document.ts";
import { pageOf, tokenRef } from "./schemas.ts";
import {
  type App,
  address,
  BAD_REQUEST,
  erc20,
  read,
  refusal,
  reportRow,
  send,
  stopClock,
  testApi,
  upper,
} from "./testing.ts";

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
});
afterAll(() => database.close());
afterEach(async () => {
  vi.useRealTimers();
  await database.db.delete(tokens);
  await database.db.delete(reports);
});

const found = async (app: App, q: string) => {
  const { items, nextCursor } = await read(app, `/v1/search?q=${encodeURIComponent(q)}`, pageOf(tokenRef));
  expect(nextCursor).toBeNull();
  return items;
};
const addresses = async (app: App, q: string) => (await found(app, q)).map((token) => token.address);
/** Tokens that Kireal has read, with the addresses 1, 2, 3 and so on. */
const put = (...rows: readonly (readonly [symbol: string | null, name: string | null])[]) =>
  database.db
    .insert(tokens)
    .values(rows.map(([symbol, name], i) => ({ address: address(i + 1), symbol, name, decimals: 18 })));

describe("searching among the tokens that Kireal knows", () => {
  const app = () => testApi(database.db).app;

  it("finds an exact symbol first, then symbols that begin like it, then names that contain it", async () => {
    await put(
      ["ZKIRE", "no match at the start"],
      ["KIREAL", null],
      ["XYZ", "The kire project"],
      ["kire", null],
      [null, "Kire"],
      ["KIRE", "Another one"],
      ["KIREX", "Kire, twice"],
      ["ABC", null],
    );
    expect(await addresses(app(), "kire")).toEqual([4, 6, 2, 7, 3, 5].map(address));
    // Among equal ones, the token with the most reports comes first.
    await database.db
      .insert(reports)
      .values([
        reportRow(1, { token: address(6) }),
        reportRow(2, { token: address(7) }),
        reportRow(3, { token: address(7) }),
        reportRow(4, { token: address(5) }),
      ]);
    expect(await addresses(app(), "kire")).toEqual([6, 4, 7, 2, 5, 3].map(address));
    expect(await addresses(app(), "  KiRe ")).toEqual([6, 4, 7, 2, 5, 3].map(address));
    expect(await found(app(), "abc")).toEqual([{ address: address(8), symbol: "ABC", name: null, decimals: 18 }]);
    expect(await found(app(), "nothing like this")).toEqual([]);
  });

  it("takes every character as it is", async () => {
    await put(["100%", "All of it"], ["1000", "One thousand"], ["A_B", null], ["AXB", null], ["C\\D", "it's; --"]);
    await database.db.insert(tokens).values({ address: address(9), symbol: "\u00c9t\u00e9 \u{1f31e}", decimals: 18 });
    const cases: [string, number[]][] = [
      ["100%", [1]],
      ["%", []],
      ["100", [2, 1]],
      ["_", []],
      ["a_b", [3]],
      ["\\", []],
      ["c\\d", [5]],
      ["it's; --", [5]],
      ["\u00c9t\u00e9 \u{1f31e}", [9]],
      ["'", [5]],
      ["$1", []],
    ];
    for (const [q, wanted] of cases)
      expect((await addresses(app(), q)).toSorted(), q).toEqual(wanted.map(address).toSorted());
  });

  it("leaves out what turned out not to be a token", async () => {
    await put(["GOOD", "Good"], ["GOOD", "Bad"], ["GOOD", "Odd"], ["GOOD", "Unread"]);
    await database.pool.query("update tokens set status = 'not_erc20' where name = 'Bad'");
    await database.pool.query("update tokens set status = 'bad_decimals' where name = 'Odd'");
    await database.pool.query("update tokens set decimals = null where name = 'Unread'");
    expect(await addresses(app(), "good")).toEqual([address(1)]);
  });

  it("finds twenty at most", async () => {
    await put(...Array.from({ length: 30 }, (_, i) => [`MANY${i}`, null] as const));
    const items = await addresses(app(), "many");
    expect(items).toEqual(Array.from({ length: 20 }, (_, i) => address(i + 1)));
    expect((await send(app(), "/v1/search?q=many")).headers.get("Cache-Control")).toBe("public, max-age=10");
  });

  it("needs between 1 and 100 characters", async () => {
    for (const query of ["", "?q=", "?q=%20%20", `?q=${"x".repeat(101)}`, "?q=a&q=b", "?Q=a"]) {
      expect(await refusal(send(app(), `/v1/search${query}`)), query).toEqual(BAD_REQUEST);
    }
    expect(await found(app(), "x".repeat(100))).toEqual([]);
  });

  it("isn't upset by characters that no text can have", async () => {
    await put(["KIRE", null]);
    for (const q of ["%00", "ki%00re", "%EF%BF%BF", "%E0%A4%A"]) {
      expect((await send(app(), `/v1/search?q=${q}`)).status, q).toBeLessThan(500);
    }
    for (const q of ["%00", "ki%00re", "a%0Ab", "a%1Bb", "a%C2%80b"]) {
      expect(await refusal(send(app(), `/v1/search?q=${q}`)), q).toEqual(BAD_REQUEST);
    }
  });

  it("looks for the same text once in ten seconds, for however many people", async () => {
    await put(["KIRE", null]);
    const passSeconds = stopClock();
    const one = app();
    const query = vi.spyOn(database.pool, "query");
    const answers = await Promise.all(Array.from({ length: 6 }, () => addresses(one, "kire")));
    const asked = query.mock.calls.length;
    query.mockRestore();
    expect([answers, asked]).toEqual([Array(6).fill([address(1)]), 1]);
    await database.db.insert(tokens).values({ address: address(2), symbol: "KIRE", decimals: 18 });
    expect(await addresses(one, "kire")).toEqual([address(1)]);
    passSeconds(10);
    expect(await addresses(one, "kire")).toEqual([address(1), address(2)]);
  });
});

describe("searching for an address", () => {
  const token = `0x${"ab".repeat(20)}` as Address;

  it("finds the token that is there, known or not", async () => {
    const passSeconds = stopClock();
    const { app, chain } = testApi(database.db);
    expect(await found(app, token)).toEqual([]);
    chain.contracts.set(token, () => "0x");
    passSeconds(15);
    expect(await found(app, token)).toEqual([]);
    chain.contracts.set(token, erc20("NEW", "New token", 6));
    passSeconds(15);
    const shown = { address: token, symbol: "NEW", name: "New token", decimals: 6 };
    expect(await found(app, token)).toEqual([shown]);
    expect(await found(app, ` ${upper(token)} `)).toEqual([shown]);
    await put(["OLD", null]);
    expect(await found(app, address(1))).toEqual([{ address: address(1), symbol: "OLD", name: null, decimals: 18 }]);
  });

  it("doesn't say that there is no token when the node can't tell", async () => {
    const { app, chain } = testApi(database.db);
    chain.contracts.set(token, erc20("NEW", "New token"));
    await found(app, address(7));
    chain.before = () => {
      throw nodeError(429, "Too Many Requests");
    };
    expect(await refusal(send(app, `/v1/search?q=${token}`))).toEqual({
      status: 503,
      code: "UPSTREAM_UNAVAILABLE",
      message: "The network is slow to answer. Try again in a moment.",
    });
    chain.before = () => {};
    expect(await found(app, token)).toHaveLength(1);
  });

  it("isn't a question for the explorer", async () => {
    const { app } = testApi(database.db, { explorer: () => Promise.reject(new Error("asked")) });
    expect(await found(app, token)).toEqual([]);
  });
});

describe("the network's explorer", () => {
  const theirs = (n: number, symbol: string, name: string | null = null): FoundToken => ({
    address: address(n),
    symbol,
    name,
  });

  it("adds tokens that Kireal doesn't know, after its own", async () => {
    await put(["KIREAL", null], ["OTHER", "Kireal's friend"]);
    const explorer = async () => [
      theirs(77, "KIREAL"),
      theirs(2, "OTHER"),
      theirs(1, "KIREAL"),
      theirs(78, "K", "Kireal"),
    ];
    const { app } = testApi(database.db, { explorer });
    expect(await found(app, "kireal")).toEqual([
      { address: address(1), symbol: "KIREAL", name: null, decimals: 18 },
      { address: address(2), symbol: "OTHER", name: "Kireal's friend", decimals: 18 },
      // Kireal hasn't read these, so it doesn't know how to show an amount.
      { address: address(77), symbol: "KIREAL", name: null, decimals: null },
      { address: address(78), symbol: "K", name: "Kireal", decimals: null },
    ]);
  });

  it("may repeat itself, but the answer doesn't", async () => {
    const explorer = async () => [theirs(77, "KIREAL"), theirs(78, "KIREAL"), theirs(77, "KIREAL")];
    expect(await addresses(testApi(database.db, { explorer }).app, "kireal")).toEqual([address(77), address(78)]);
  });

  it("only fills what is left of twenty", async () => {
    await put(...Array.from({ length: 15 }, (_, i) => [`MANY${i}`, null] as const));
    const many = Array.from({ length: 50 }, (_, i) => theirs(100 + i, "MANY"));
    const { app } = testApi(database.db, { explorer: async () => many });
    const wanted = [...Array.from({ length: 15 }, (_, i) => i + 1), 100, 101, 102, 103, 104];
    expect(await addresses(app, "many")).toEqual(wanted.map(address));
  });

  it("is asked once for the same text, however it's written", async () => {
    const asked: string[] = [];
    const explorer = async (text: string) => {
      asked.push(text);
      return [theirs(77, "KIREAL")];
    };
    const { app } = testApi(database.db, { explorer });
    const answers = await Promise.all(["kireal", "KIREAL", " Kireal ", "kireal"].map((q) => addresses(app, q)));
    expect(answers).toEqual(Array(4).fill([address(77)]));
    expect(await addresses(app, "other")).toEqual([address(77)]);
    expect(asked).toEqual(["kireal", "other"]);
  });

  it("is left alone for ten seconds after it has failed, and then asked again", async () => {
    await put(["KIREAL", null]);
    let [asked, works] = [0, false];
    const explorer = async () => {
      asked++;
      if (!works) throw new Error("The explorer answered 503");
      return [theirs(77, "KIREAL")];
    };
    const passSeconds = stopClock();
    const { app } = testApi(database.db, { explorer });
    const own = [address(1)];
    expect(await addresses(app, "kireal")).toEqual(own);
    works = true;
    expect([await addresses(app, "kireal"), await addresses(app, "other"), asked]).toEqual([own, [], 1]);
    passSeconds(10);
    // Nobody remembers that there was nothing.
    expect(await addresses(app, "kireal")).toEqual([address(1), address(77)]);
    expect(asked).toBe(2);
  });

  it("is reported when it fails, and then again only after it has worked in between", async () => {
    let works = false;
    const explorer = async () => {
      if (!works) throw new Error("The explorer answered 403");
      return [];
    };
    const passSeconds = stopClock();
    const { app, logged } = testApi(database.db, { explorer });
    let texts = 0;
    /** How often it was reported after one more search, for something new and after its rest. */
    const warnings = async () => {
      passSeconds(10);
      await found(app, `secret ${texts++}`);
      return logged.filter(({ level }) => level === "warn").length;
    };
    expect([await warnings(), await warnings(), await warnings()]).toEqual([1, 1, 1]);
    works = true;
    expect(await warnings()).toBe(1);
    works = false;
    expect([await warnings(), await warnings()]).toEqual([2, 2]);
    expect(inspect(logged, { depth: 9 })).toContain("The explorer answered 403");
    expect(inspect(logged, { depth: 9 })).not.toContain("secret");
  });

  it("isn't promised on mainnet, where it doesn't answer programs", async () => {
    const answer = await send(testApi(database.db).app, "/v1/openapi.json");
    const { paths } = documentSchema.parse(await answer.json());
    expect(paths["/v1/search"]?.get?.description).toContain("if it answers programs. On mainnet it doesn't.");
  });

  describe("over HTTP", () => {
    let server: Server;
    let answer: (response: ServerResponse, path: string) => void = () => {};
    let url = "";
    beforeAll(async () => {
      server = createServer((request, response) => answer(response, request.url ?? "")).listen(0, "127.0.0.1");
      await once(server, "listening");
      url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    });
    afterAll(() => {
      server.closeAllConnections();
      server.close();
    });
    // As in main.ts.
    const app = () => testApi(database.db, { explorer: (text) => searchExplorer(url, text) }).app;

    it("is found with the text that somebody typed", async () => {
      const paths: string[] = [];
      answer = (response, path) => {
        paths.push(path);
        const item = {
          type: "token",
          token_type: "ERC-20",
          address_hash: upper(address(0xabc)),
          symbol: "K&R",
          name: "?",
        };
        response.end(JSON.stringify({ items: [item], next_page_params: null }));
      };
      expect(await found(app(), "K&R #1")).toEqual([
        { address: address(0xabc), symbol: "K&R", name: "?", decimals: null },
      ]);
      expect(paths).toEqual(["/api/v2/search?q=k%26r%20%231"]);
    });

    it("isn't waited for longer than two seconds, and nobody notices that it's broken", async () => {
      await put(["KIREAL", null]);
      const own = [address(1)];
      const troubles: Record<string, typeof answer> = {
        "never answers": () => {},
        "stops in the middle": (response) => void response.write('{"items":['),
        "is down": (response) => void response.writeHead(503).end("{}"),
        "refuses programs": (response) => void response.writeHead(200).end("<html>Are you human?</html>"),
        "answers with nonsense": (response) => void response.end('{"items":[null,7,{"type":"token"}]}'),
        "breaks the connection": (response) => void response.destroy(),
      };
      for (const [name, trouble] of Object.entries(troubles)) {
        answer = trouble;
        const started = performance.now();
        expect(await addresses(app(), "kireal"), name).toEqual(own);
        expect(performance.now() - started, name).toBeLessThan(4_000);
      }
    });
  });
});
