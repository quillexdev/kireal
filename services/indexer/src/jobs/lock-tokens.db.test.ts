import { erc20Abi } from "@kireal/chain";
import { contract, FakeChain, nodeError } from "@kireal/chain/testing";
import { locks, tokens } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import type { Address } from "@kireal/engine";
import { asc } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, inject, it } from "vitest";
import { readLockTokens } from "./lock-tokens.ts";

let database: TestDatabase;
let chain: FakeChain;
beforeEach(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
  chain = new FakeChain();
});
afterEach(() => database.close());

const address = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
let id = 1n;
const lock = (token: Address): typeof locks.$inferInsert => ({
  id: id++,
  token,
  creator: address(1),
  beneficiary: address(2),
  total: 5n,
  startAt: 1,
  cliffAt: 1,
  duration: 3_600,
  transferable: false,
  createdTx: `0x${id.toString(16).padStart(64, "0")}`,
  createdBlock: 1n,
  createdAt: new Date(),
});
const erc20 = (symbol: string, decimals = 18) =>
  contract(erc20Abi, {
    symbol: () => symbol,
    name: () => `The ${symbol}`,
    decimals: () => decimals,
    totalSupply: () => 1_000n,
  });
const read = () => readLockTokens(database.db, chain.client);
const stored = () => database.db.select().from(tokens).orderBy(asc(tokens.address));

describe("the tokens of the locks", () => {
  it("get their names, except for those that are known already", async () => {
    expect(await read()).toBe(0);
    expect(chain.requests).toEqual([]);
    const [known, plain, odd, none, gone] = [address(11), address(12), address(13), address(14), address(15)];
    await database.db.insert(tokens).values({ address: known, symbol: "OLD", decimals: 6 });
    chain.contracts.set(known, erc20("NEW"));
    chain.contracts.set(plain, erc20("PLAIN", 9));
    chain.contracts.set(odd, erc20("ODD", 77));
    chain.contracts.set(none, contract(erc20Abi, {}));
    await database.db.insert(locks).values([known, plain, plain, odd, none, gone].map(lock));
    expect(await read()).toBe(4);
    const nothing = { symbol: null, name: null, decimals: null };
    expect(await stored()).toMatchObject([
      { address: known, symbol: "OLD", decimals: 6, status: "ok" },
      { address: plain, symbol: "PLAIN", name: "The PLAIN", decimals: 9, status: "ok" },
      { address: odd, ...nothing, status: "bad_decimals" },
      { address: none, ...nothing, status: "not_erc20" },
      { address: gone, ...nothing, status: "not_erc20" },
    ]);
    expect(await read()).toBe(0);
  });

  it("are read ten at a time", async () => {
    const many = Array.from({ length: 23 }, (_, i) => address(100 + i));
    for (const token of many) chain.contracts.set(token, erc20("MANY"));
    await database.db.insert(locks).values(many.map(lock));
    expect([await read(), await read(), await read(), await read()]).toEqual([10, 10, 3, 0]);
    expect(await stored()).toHaveLength(23);
  });

  it("aren't given up when the node is in trouble, and one of them doesn't hold up the others", async () => {
    const [fine, stuck] = [address(21), address(22)];
    chain.contracts.set(fine, erc20("FINE"));
    chain.contracts.set(stuck, erc20("STUCK"));
    await database.db.insert(locks).values([fine, stuck].map(lock));
    chain.before = () => {
      throw nodeError(429, "Too Many Requests");
    };
    await expect(read()).rejects.toThrow("Too Many Requests");
    expect(await stored()).toEqual([]);
    chain.before = (_method, calls) => {
      if (calls.some(({ to }) => to === stuck)) throw nodeError(-32_000, "header not found");
    };
    await expect(read()).rejects.toThrow("header not found");
    expect(await stored()).toMatchObject([{ address: fine, symbol: "FINE", status: "ok" }]);
    chain.before = () => {};
    expect(await read()).toBe(1);
    expect(await stored()).toHaveLength(2);
  });
});
