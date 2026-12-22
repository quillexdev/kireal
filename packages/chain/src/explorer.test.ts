import { once } from "node:events";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { searchExplorer } from "./explorer.ts";

type Answer = (response: ServerResponse, request: IncomingMessage) => void;
let server: Server;
let answer: Answer = () => {};
let api = "";
beforeAll(async () => {
  server = createServer((request, response) => answer(response, request)).listen(0, "127.0.0.1");
  await once(server, "listening");
  api = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const ADDRESS = "0xAbCdEfAbCdEfAbCdEfAbCdEfAbCdEfAbCdEfAbCd";
const FOUND = { address: ADDRESS.toLowerCase(), symbol: "KIRE", name: "Kireal" };
/** One token, as Blockscout describes it. */
const item = {
  type: "token",
  token_type: "ERC-20",
  address_hash: ADDRESS,
  symbol: "KIRE",
  name: "Kireal",
  token_url: `/token/${ADDRESS}`,
  exchange_rate: null,
  total_supply: "1000",
};
const items =
  (...list: readonly unknown[]): Answer =>
  (response) =>
    void response.setHeader("Content-Type", "application/json").end(JSON.stringify({ items: list }));

describe("the search in an explorer", () => {
  it("finds tokens with the text exactly as it was typed", async () => {
    const asked: (string | undefined)[] = [];
    answer = (response, request) => {
      asked.push(`${request.method} ${request.url}`);
      items(item)(response, request);
    };
    const texts = ["kire", "a b&q=c#d", "100%", "../../x?y", "\u00e9\u{1f31e}"];
    for (const text of texts) expect(await searchExplorer(api, text)).toEqual([FOUND]);
    expect(asked).toEqual(texts.map((text) => `GET /api/v2/search?q=${encodeURIComponent(text)}`));
  });

  it("takes what is a token of the right kind, and leaves the rest", async () => {
    const without = (key: keyof typeof item) => Object.fromEntries(Object.entries(item).filter(([k]) => k !== key));
    answer = items(
      { ...item, type: "address" },
      { ...item, type: "contract" },
      { ...item, token_type: "ERC-721" },
      { ...item, token_type: "ERC-1155" },
      { ...item, address_hash: "0x12" },
      { ...item, address_hash: `${ADDRESS}00` },
      { ...item, address_hash: `${ADDRESS}\n` },
      { ...item, address_hash: "javascript:alert(1)" },
      { ...item, symbol: 7 },
      without("address_hash"),
      without("symbol"),
      { type: "block", block_number: 7 },
      null,
      "token",
      [],
      { ...item, symbol: null, name: null },
      item,
    );
    expect(await searchExplorer(api, "kire")).toEqual([{ ...FOUND, symbol: null, name: null }, FOUND]);
  });

  it("cleans the names, because anybody can choose them", async () => {
    answer = items({ ...item, symbol: "US\u200bDG\u202e", name: `  Real\n\tDollar\0 ${"!".repeat(100)}` });
    const [token] = await searchExplorer(api, "usdg");
    expect(token?.symbol).toBe("USDG");
    expect(token?.name).toMatch(/^Real Dollar !+/);
    expect(token?.name?.length).toBeLessThanOrEqual(33);
    answer = items({ ...item, symbol: "\u202e\u200b", name: " " });
    expect(await searchExplorer(api, "usdg")).toEqual([{ ...FOUND, symbol: null, name: null }]);
  });

  it("finds nothing if the explorer doesn't search for such a text", async () => {
    for (const status of [400, 422]) {
      answer = (response) => void response.writeHead(status).end('{"message":"Invalid parameter(s)"}');
      expect(await searchExplorer(api, "?"), String(status)).toEqual([]);
    }
  });

  it("fails if the explorer is broken, so that nobody takes that for an answer", async () => {
    const body =
      (text: string, status = 200): Answer =>
      (response) =>
        void response.writeHead(status, { "Content-Type": "application/json" }).end(text);
    const good = JSON.stringify({ items: [item] });
    const troubles: Record<string, Answer> = {
      "is down": body(good, 503),
      "wants less questions": body(good, 429),
      "has nothing here": body(good, 404),
      "shows a page for people": body("<!doctype html><title>Just a moment...</title>"),
      "says nothing": body(""),
      "stops too early": body(good.slice(0, -5)),
      "has another form": body(JSON.stringify([item])),
      "has no list": body(JSON.stringify({ items: null })),
      "says null": body("null"),
      "breaks the connection": (response) => void response.destroy(),
      "sends us elsewhere": (response, request) =>
        request.url?.startsWith("/api/v2")
          ? void response.writeHead(302, { Location: `${api}/other` }).end()
          : void response.end(good),
    };
    for (const [name, trouble] of Object.entries(troubles)) {
      answer = trouble;
      await expect(searchExplorer(api, "kire"), name).rejects.toThrow();
    }
    await expect(searchExplorer("http://127.0.0.1:1/api", "kire")).rejects.toThrow();
    await expect(searchExplorer("not an address", "kire")).rejects.toThrow();
    // Half of a character that needs two has no form in an address.
    answer = items(item);
    await expect(searchExplorer(api, "\ud800")).rejects.toThrow();
  });

  it("doesn't wait longer than two seconds, not even for one that keeps talking", async () => {
    const slow: Record<string, Answer> = {
      "never answers": () => {},
      "never finishes": (response) => {
        response.write('{"items":[');
        const talk = setInterval(() => response.write(`${JSON.stringify(item)},`), 50);
        response.on("close", () => clearInterval(talk));
      },
    };
    for (const [name, trouble] of Object.entries(slow)) {
      answer = trouble;
      const started = performance.now();
      await expect(searchExplorer(api, "kire"), name).rejects.toThrow();
      const took = performance.now() - started;
      expect(took, name).toBeGreaterThan(1_900);
      expect(took, name).toBeLessThan(3_500);
    }
  });
});
