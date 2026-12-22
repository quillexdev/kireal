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
 * Tokens that a Blockscout explorer finds for a text. `api` is its address with /api. It fails if the explorer is slow,
 * down or closed to programs. Kireal works without one, so callers go on with nothing.
 */
export async function searchExplorer(api: string, text: string): Promise<readonly FoundToken[]> {
  const url = `${api}/v2/search?q=${encodeURIComponent(text)}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(PATIENCE_MS), redirect: "error" });
  // It doesn't search for such a text.
  if (response.status === 400 || response.status === 422) return [];
  if (!response.ok) throw new Error(`The explorer answered ${response.status}`);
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
}
