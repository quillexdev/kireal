import type { Address } from "@kireal/engine";
import { BlockNotFoundError, HttpRequestError, parseAbi, RpcRequestError, TimeoutError } from "viem";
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
  return { asked, client: { getLogs, getBlock } as never };
}
/** Of a node that has every block. */
const getBlock = async () => ({});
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
    const reader = readerOf([{ client: { getLogs, getBlock } as never }], clock);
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

  it("believes an endpoint only if it has the last one of the blocks", async () => {
    /** It knows the blocks up to `head`, and says nothing about any others. */
    const nodeWith = (head: number, name: string) => {
      const looked: number[] = [];
      const getLogs = async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) =>
        range(Number(fromBlock), Math.min(Number(toBlock), head)).map((n) => ({ blockNumber: BigInt(n), name }));
      const getBlock = async ({ blockNumber }: { blockNumber: bigint }) => {
        looked.push(Number(blockNumber));
        if (blockNumber > BigInt(head)) throw new BlockNotFoundError({ blockNumber });
        return {};
      };
      return { looked, client: { getLogs, getBlock } as never };
    };
    const from = (logs: readonly unknown[]) => [...new Set((logs as { name: string }[]).map(({ name }) => name))];
    const clock = { ms: 0 };
    const [late, other] = [nodeWith(59, "late"), nodeWith(1_000, "other")];
    const reader = readerOf([late, other], clock);

    const first = await reader.read(query, 0n, 49n, signal);
    expect([blocksOf(first.logs), from(first.logs), late.looked]).toEqual([range(0, 49), ["late"], [49]]);
    const second = await reader.read(query, 50n, 99n, signal);
    expect([blocksOf(second.logs), second.to, from(second.logs)]).toEqual([range(50, 99), 99n, ["other"]]);
    expect(other.looked).toEqual([99]);

    // Reading everything asks for that in every step.
    const [behind, whole] = [nodeWith(149, "behind"), nodeWith(1_000, "whole")];
    const all = await readerOf([behind, whole], clock).readAll(query, 0n, 299n, signal);
    expect([blocksOf(all), from(all)]).toEqual([range(0, 299), ["behind", "whole"]]);
    // Whoever knows that every node has these blocks saves the request, and gets what there is.
    const old = nodeWith(59, "old");
    const { logs } = await readerOf([old], clock).read(query, 50n, 99n, signal, { isOld: true });
    expect([blocksOf(logs), old.looked]).toEqual([range(50, 59), []]);
    // Alone, it's waited for.
    const alone = nodeWith(59, "late");
    const ending = new AbortController();
    const waiting = new LogReader([], {
      clients: [alone.client],
      now: () => clock.ms,
      sleep: async (ms) => {
        clock.ms += ms;
        if (alone.looked.length === 3) ending.abort(new Error("still waiting"));
      },
    });
    await expect(waiting.read(query, 50n, 99n, ending.signal)).rejects.toThrow("still waiting");
  });

  it("doesn't take the blocks that an endpoint gets later for those that it had when it answered", async () => {
    const clock = { ms: 0 };
    let head = 59;
    const catchingUp = {
      getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
        const logs = range(Number(fromBlock), Math.min(Number(toBlock), head)).map((n) => ({ blockNumber: BigInt(n) }));
        // The other blocks arrive right after its answer.
        head = 120;
        return logs;
      },
      getBlock: async ({ blockNumber }: { blockNumber: bigint }) => {
        if (blockNumber > BigInt(head)) throw new BlockNotFoundError({ blockNumber });
        return {};
      },
    };
    const spare = endpoint(() => {}, clock);
    const reader = readerOf([{ client: catchingUp as never }, spare], clock);
    expect(blocksOf((await reader.read(query, 50n, 99n, signal)).logs)).toEqual(range(50, 99));
  });

  it("asks the others for a minute after an answer in which something was missing", async () => {
    const clock = { ms: 0 };
    const [node, other] = [endpoint(() => {}, clock), endpoint(() => {}, clock)];
    const asked = async (reader: LogReader) => {
      const { distrust } = await reader.read(query, 0n, 9n, signal);
      return { distrust, times: [node.asked.length, other.asked.length], at: clock.ms };
    };
    const both = readerOf([node, other], clock);
    const first = await asked(both);
    first.distrust();
    expect([first.times, (await asked(both)).times]).toEqual([
      [1, 0],
      [1, 1],
    ]);
    clock.ms = 60_000;
    expect((await asked(both)).times).toEqual([2, 1]);

    // If there are no others, there's nothing to wait for.
    const alone = readerOf([node], clock);
    (await asked(alone)).distrust();
    expect(await asked(alone)).toMatchObject({ times: [4, 1], at: 60_000 });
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
