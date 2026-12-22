import type { Address } from "@kireal/engine";
import { HttpRequestError, parseAbi, RpcRequestError, TimeoutError } from "viem";
import { describe, expect, it } from "vitest";
import { LogReader } from "./logs.ts";

const query = { address: `0x${"11".repeat(20)}` as Address, events: parseAbi(["event Ping(uint256 n)"]) };
const { signal } = new AbortController();
const body = {};
const rpcError = (code: number, message: string) =>
  new RpcRequestError({ body, url: "https://node", error: { code, message } });

/** Every block has one log. `answer` can refuse a request, or let the clock run. */
function endpoint(answer: (blocks: number, clock: { ms: number }) => void, clock: { ms: number }) {
  const asked: number[] = [];
  const getLogs = async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
    const blocks = Number(toBlock - fromBlock + 1n);
    asked.push(blocks);
    answer(blocks, clock);
    return Array.from({ length: blocks }, (_, i) => ({ blockNumber: fromBlock + BigInt(i) }));
  };
  return { asked, client: { getLogs } as never };
}
function readerOf(endpoints: { client: never }[], clock: { ms: number }, startRange = 100n, maxRange = 1_600n) {
  return new LogReader([], {
    clients: endpoints.map((e) => e.client),
    startRange,
    maxRange,
    now: () => clock.ms,
    sleep: async (ms) => {
      clock.ms += ms;
    },
  });
}
const blocksOf = (logs: readonly unknown[]) => (logs as { blockNumber: bigint }[]).map((l) => Number(l.blockNumber));
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe("LogReader", () => {
  it("asks for more blocks after each light answer, up to its limit", async () => {
    const clock = { ms: 0 };
    const node = endpoint(() => {}, clock);
    const logs = await readerOf([node], clock).readAll(query, 5n, 6_000n, signal);
    expect(blocksOf(logs)).toEqual(range(5, 6_000));
    expect(node.asked).toEqual([100, 200, 400, 800, 1_600, 1_600, 1_296]);
  });

  it("asks for fewer when the endpoint refuses, whatever its limit is", async () => {
    for (const limit of [1, 7, 100, 333]) {
      const clock = { ms: 0 };
      const node = endpoint((blocks) => {
        if (blocks > limit) throw rpcError(-32_602, `The range is limited to ${limit} blocks`);
      }, clock);
      const logs = await readerOf([node], clock).readAll(query, 0n, 999n, signal);
      expect(blocksOf(logs)).toEqual(range(0, 999));
      // After the first refusals it stays below the limit, and only rarely looks whether more is possible.
      const refused = node.asked.filter((blocks) => blocks > limit).length;
      expect(refused).toBeLessThan(12 + node.asked.length / 20);
    }
  });

  it("recovers quickly after a crowded stretch, although the endpoint limits the number of logs", async () => {
    const clock = { ms: 0 };
    const asked: number[] = [];
    // Blocks 2,000 to 2,999 have ten times as many logs as the others, and no answer may have more than 2,000.
    const logsIn = (from: number, to: number) => {
      const crowded = Math.max(0, Math.min(to, 2_999) - Math.max(from, 2_000) + 1);
      return to - from + 1 + crowded * 9;
    };
    const getLogs = async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
      asked.push(Number(toBlock - fromBlock + 1n));
      const logs = logsIn(Number(fromBlock), Number(toBlock));
      if (logs > 2_000) throw rpcError(-32_000, "logs matched by query exceeds limit of 2000");
      return Array.from({ length: logs }, () => ({}));
    };
    const reader = readerOf([{ client: { getLogs } as never }], clock);
    const logs = await reader.readAll(query, 0n, 19_999n, signal);
    expect(logs.length).toBe(20_000 + 9_000);
    expect(asked.length).toBeLessThan(45);
    // The last stretch is read with the largest range again.
    expect(asked.slice(-5, -1)).toEqual([1_600, 1_600, 1_600, 1_600]);
  });

  it("asks for fewer after a timeout and stops growing after a slow answer", async () => {
    const clock = { ms: 0 };
    let first = true;
    const node = endpoint((_, c) => {
      c.ms += 2_000;
      if (!first) return;
      first = false;
      throw new TimeoutError({ body, url: "https://node" });
    }, clock);
    await readerOf([node], clock).readAll(query, 0n, 199n, signal);
    expect(node.asked).toEqual([100, 50, 50, 50, 50]);
  });

  it("waits for a busy endpoint without asking for less", async () => {
    const clock = { ms: 0 };
    let busy = 2;
    const node = endpoint(() => {
      if (busy-- > 0) throw rpcError(429, "Too Many Requests");
    }, clock);
    const spare = endpoint(() => {}, clock);
    await readerOf([node, spare], clock).readAll(query, 0n, 99n, signal);
    expect(node.asked).toEqual([100, 100, 100]);
    expect(spare.asked).toEqual([]);
    expect(clock.ms).toBe(3_000);
  });

  it("moves on when an endpoint is down for longer, and comes back to it later", async () => {
    const clock = { ms: 0 };
    let down = true;
    const node = endpoint(() => {
      if (down) throw new HttpRequestError({ body, url: "https://node", status: 503 });
    }, clock);
    const spare = endpoint(() => {}, clock);
    const reader = readerOf([node, spare], clock);
    await reader.readAll(query, 0n, 99n, signal);
    expect(node.asked.length).toBe(4);
    expect(spare.asked).toEqual([100]);
    down = false;
    clock.ms += 60_000;
    await reader.readAll(query, 100n, 199n, signal);
    expect(node.asked.length).toBe(5);
  });

  it("stops when the process ends", async () => {
    const clock = { ms: 0 };
    const node = endpoint(() => {
      throw new HttpRequestError({ body, url: "https://node" });
    }, clock);
    const ending = AbortSignal.abort(new Error("the end"));
    await expect(readerOf([node], clock).readAll(query, 0n, 9n, ending)).rejects.toThrow("the end");
  });
});
