import { KNOWN_FEES, LogReader, MAINNET } from "@kireal/chain";
import type { Address } from "@kireal/engine";
import type { PublicClient } from "viem";
import { describe, expect, it } from "vitest";
import { unknownFees } from "./fee-tiers.ts";

const { signal } = new AbortController();
const factory: Address = MAINNET.uniswap.v3Factory;
/** A chain whose blocks can't change up to this one. */
const chainAt = (safe: () => bigint) =>
  ({ getBlock: async () => ({ number: safe(), hash: "0x01", timestamp: 1n }) }) as unknown as PublicClient;
/** Of a node that has every block. */
const getBlock = async () => ({});

describe("fee tiers that reports don't know", () => {
  it("are found once Uniswap enables them, without reading old blocks again", async () => {
    let safe = 1_000n;
    const enabled = [...KNOWN_FEES.map((fee, i) => ({ fee, block: BigInt(i) })), { fee: 1_500, block: 1_001n }];
    const asked: { address: Address; fromBlock: bigint; toBlock: bigint }[] = [];
    const node = {
      getBlock,
      getLogs: async (query: (typeof asked)[number] & { events: readonly { name: string }[] }) => {
        expect(query.events.map(({ name }) => name)).toEqual(["FeeAmountEnabled"]);
        asked.push(query);
        const inRange = enabled.filter(({ block }) => block >= query.fromBlock && block <= query.toBlock);
        return inRange.map(({ fee }) => ({ args: { fee, tickSpacing: 1 } }));
      },
    } as unknown as PublicClient;
    const reader = new LogReader([], { clients: [node], startRange: 600n });
    const look = unknownFees({ client: chainAt(() => safe), reader, factory, signal });

    expect(await look()).toEqual([]);
    expect(asked.map(({ address, fromBlock, toBlock }) => [address, fromBlock, toBlock])).toEqual([
      [factory, 0n, 599n],
      [factory, 600n, 1_000n],
    ]);
    // Nothing new, so there is nothing to ask for.
    asked.length = 0;
    expect(await look()).toEqual([]);
    expect(asked).toEqual([]);

    safe = 1_100n;
    expect(await look()).toEqual([1_500]);
    expect(asked.map(({ fromBlock, toBlock }) => [fromBlock, toBlock])).toEqual([[1_001n, 1_100n]]);
    // It's said every day until reports know it.
    expect(await look()).toEqual([1_500]);
  });

  it("aren't missed if the node has trouble, only found later", async () => {
    let broken = true;
    const node = {
      getBlock,
      getLogs: async () => {
        if (broken) throw new Error("fetch failed");
        return [{ args: { fee: 77, tickSpacing: 1 } }];
      },
    } as unknown as PublicClient;
    let rests = 0;
    const sleep = async () => {
      broken = ++rests < 3;
    };
    const reader = new LogReader([], { clients: [node], sleep });
    expect(await unknownFees({ client: chainAt(() => 5n), reader, factory, signal })()).toEqual([77]);
  });

  it("aren't missed if the node that answers doesn't have the newest blocks yet", async () => {
    // It says that nothing has happened there. Nobody asks about these blocks a second time.
    const behind = { getBlock: () => Promise.reject(new Error("header not found")), getLogs: async () => [] };
    const other = { getBlock, getLogs: async () => [{ args: { fee: 77, tickSpacing: 1 } }] };
    const clients = [behind, other] as unknown as PublicClient[];
    let now = 0;
    const sleep = async (ms: number) => {
      now += ms;
    };
    const reader = new LogReader([], { clients, now: () => now, sleep });
    expect(await unknownFees({ client: chainAt(() => 5n), reader, factory, signal })()).toEqual([77]);
  });
});
