import type { Address } from "@kireal/engine";
import { z } from "zod";
import { cleanText } from "./token.ts";

export interface FoundToken {
  readonly address: Address;
  /** Both were written by whoever made the token. */
  readonly symbol: string | null;
  readonly name: string | null;
}

const PATIENCE_MS = 2_000;
const answer = z.object({ items: z.array(z.unknown()) });
const token = z.object({
  type: z.literal("token"),
  token_type: z.literal("ERC-20"),
  address_hash: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  symbol: z.string().nullable(),
  name: z.string().nullable(),
});

/**
 * Tokens that a Blockscout explorer finds for a text. `api` is its address with /api. Kireal works without an explorer,
 * so one that is slow, down or closed to programs has simply found nothing.
 */
export async function searchExplorer(api: string, text: string): Promise<readonly FoundToken[]> {
  try {
    const url = `${api}/v2/search?q=${encodeURIComponent(text)}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(PATIENCE_MS), redirect: "error" });
    if (!response.ok) return [];
    return answer.parse(await response.json()).items.flatMap((item) => {
      const found = token.safeParse(item);
      if (!found.success) return [];
      const { address_hash, symbol, name } = found.data;
      return {
        address: address_hash.toLowerCase() as Address,
        symbol: symbol === null ? null : cleanText(symbol),
        name: name === null ? null : cleanText(name),
      };
    });
  } catch {
    return [];
  }
}
