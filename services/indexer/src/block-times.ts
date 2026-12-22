import { readBlock } from "@kireal/chain";
import type { Hex } from "@kireal/engine";
import type { PublicClient } from "viem";

interface Position {
  readonly blockNumber: bigint;
  readonly blockHash: Hex;
}
export type BlockTimes = (logs: readonly Position[]) => Promise<ReadonlyMap<Hex, Date>>;

const KEEP = 5_000;

/** Finds when the blocks of some logs were made. Blocks are remembered, because recent ones are read again and again. */
export function blockTimes(client: PublicClient): BlockTimes {
  const known = new Map<Hex, Date>();
  return async (logs) => {
    const wanted = new Map(logs.map((l) => [l.blockHash, l.blockNumber]));
    const missing = [...wanted].filter(([hash]) => !known.has(hash));
    const work = async () => {
      for (let next = missing.pop(); next; next = missing.pop()) {
        const [hash, number] = next;
        const block = await readBlock(client, number);
        // The logs belong to a block that has been replaced since. The next round reads them again.
        if (block.hash !== hash) throw new Error(`Block ${number} has changed`);
        known.set(hash, new Date(Number(block.timestamp) * 1000));
      }
    };
    await Promise.all(Array.from({ length: 5 }, work));
    const times = new Map([...wanted.keys()].map((hash) => [hash, known.get(hash) as Date]));
    for (const hash of known.keys()) {
      if (known.size <= KEEP) break;
      if (!wanted.has(hash)) known.delete(hash);
    }
    return times;
  };
}
