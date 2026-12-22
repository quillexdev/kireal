import { type Address, KirealError } from "@kireal/engine";
import { parseAbi } from "viem";
import { describe, expect, it } from "vitest";
import { ask, BlockReader, MAX_CALLS, RequestBudget } from "./multicall.ts";
import { contract, FakeChain, nodeError, Revert } from "./testing.ts";

const abi = parseAbi(["function half(uint256 n) view returns (uint256)"]);
const place = `0x${"ab".repeat(20)}` as Address;
const half = (n: number, gas?: number) => ask(place, abi, "half", [BigInt(n)], gas);

function chain() {
  const fake = new FakeChain();
  const work = (n: bigint) => {
    if (n % 2n === 1n) throw new Revert("0xdeadbeef");
    return n / 2n;
  };
  fake.contracts.set(place, contract(abi, { half: work as never }));
  return fake;
}
const codeOf = async (work: Promise<unknown>) =>
  work.then(
    () => "no error",
    (error) => (error instanceof KirealError ? error.code : String(error)),
  );

describe("BlockReader", () => {
  it("answers many questions in few requests, in order and at its own block", async () => {
    const fake = chain();
    const count = 2 * MAX_CALLS + 1;
    const answers = await new BlockReader(fake.client, 77n).all(Array.from({ length: count }, (_, i) => half(2 * i)));
    expect(answers).toEqual(Array.from({ length: count }, (_, i) => BigInt(i)));
    expect(fake.requests).toEqual([MAX_CALLS, MAX_CALLS, 1].map((calls) => ({ method: "eth_call", block: 77n, calls })));
  });

  it("splits questions that need much gas, and still asks one that needs too much", async () => {
    const fake = chain();
    await new BlockReader(fake.client, 1n).all([half(2, 20e6), half(4, 5e6), half(6, 1), half(8, 90e6), half(10, 1)]);
    expect(fake.requests.map((r) => r.calls)).toEqual([2, 1, 1, 1]);
  });

  it("asks a refused question again alone, unless its reason is final", async () => {
    const fake = chain();
    const reader = new BlockReader(fake.client, 1n);
    const refused = { ok: false, reason: "0xdeadbeef" };
    expect(await reader.settle([half(2), half(3)])).toEqual([{ ok: true, value: 1n }, refused]);
    expect(fake.requests.map((r) => r.calls)).toEqual([2, 1]);
    expect(await reader.settle([half(2), half(3)], { isFinal: () => true })).toEqual([{ ok: true, value: 1n }, refused]);
    // A question that was already alone isn't repeated.
    expect(await reader.settle([half(3)])).toEqual([refused]);
    expect(fake.requests.map((r) => r.calls)).toEqual([2, 1, 2, 1]);
    await expect(reader.all([half(2), half(3)])).rejects.toThrow(/refused 0x\w+ at block 1: 0xdeadbeef/);
  });

  it("asks one by one when a request runs out of gas as a whole", async () => {
    const fake = chain();
    fake.before = (_, calls) => {
      if (calls.length > 1) throw nodeError(-32000, "out of gas");
    };
    const answers = await new BlockReader(fake.client, 1n).settle([half(2), half(4)]);
    expect(answers).toEqual([1n, 2n].map((value) => ({ ok: true, value })));
  });

  it("never takes a node's trouble for the answer of a contract", async () => {
    for (const [code, message] of [
      [-32000, "historical state 0xab is not available"],
      [-32000, "missing trie node 12ab (path )"],
      [-32000, "header not found"],
      [-32602, "Archive requests require a personal token"],
      [429, "Too Many Requests"],
    ] as const) {
      const fake = chain();
      fake.before = () => {
        throw nodeError(code, message);
      };
      await expect(new BlockReader(fake.client, 1n).settle([half(2)])).rejects.toThrow();
    }
  });

  it("treats an address without code and a senseless answer as refusals", async () => {
    const fake = chain();
    const nobody = ask(`0x${"cd".repeat(20)}`, abi, "half", [2n]);
    fake.contracts.set(place, () => "0x1234");
    expect(await new BlockReader(fake.client, 1n).settle([nobody, half(2)])).toEqual([
      { ok: false, reason: "0x" },
      { ok: false, reason: "0x" },
    ]);
  });

  it("stops at the limits of a report, over all of its readers", async () => {
    const fake = chain();
    const budget = new RequestBudget(3);
    const [a, b] = [new BlockReader(fake.client, 1n, budget), new BlockReader(fake.client, 1n, budget)];
    await Promise.all([a.all([half(2)]), b.all([half(2)]), a.hasCode(place)]);
    expect(await codeOf(b.header())).toBe("TOO_MANY_CALLS");
    expect(fake.requests).toHaveLength(3);
    const late = new BlockReader(fake.client, 1n, new RequestBudget(400, Date.now() - 1));
    expect(await codeOf(late.all([half(2)]))).toBe("REPORT_TIMEOUT");
    expect(fake.requests).toHaveLength(3);
  });

  it("sends at most six requests at a time, and loses none", async () => {
    const fake = chain();
    let running = 0;
    let most = 0;
    fake.before = async (_, calls) => {
      most = Math.max(most, ++running);
      await new Promise((done) => setTimeout(done, 5));
      running--;
      if (calls.length === 1 && fake.requests.length % 5 === 0) throw nodeError(-32000, "out of gas");
    };
    const answers = await new BlockReader(fake.client, 1n).settle(Array.from({ length: 40 }, (_, i) => half(2 * i, 30e6)));
    expect(answers).toHaveLength(40);
    expect(most).toBe(6);
  });
});
