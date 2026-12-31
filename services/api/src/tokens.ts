import {
  BlockReader,
  type ChainConfig,
  findV3Pools,
  isNodeTrouble,
  type QuoteAsset,
  quoteAssets,
  quoteTokens,
  readToken,
} from "@kireal/chain";
import { type Database, reports, tokens, v4Pools } from "@kireal/db";
import { type Address, KirealError } from "@kireal/engine";
import { memo } from "@kireal/service-shared/memo";
import { and, eq, inArray, or } from "drizzle-orm";
import type { PublicClient } from "viem";
import type { HeadReader } from "./head.ts";
import { within } from "./pace.ts";

export interface TokenFacts {
  readonly address: Address;
  readonly symbol: string | null;
  readonly name: string | null;
  readonly decimals: number;
}
export interface TokenReader {
  /**
   * A token's own words, from the database or else from the chain. Fails if there is no token at the address. `look` is
   * called before the chain is asked, and can refuse that. An answer that is still remembered doesn't need it.
   */
  find(token: Address, look?: () => void): Promise<TokenFacts>;
  /** The assets that some pool pays for this token. */
  quotes(token: Address): Promise<readonly QuoteAsset[]>;
}

export interface TokenReaderOptions {
  readonly db: Database;
  readonly client: PublicClient;
  readonly head: HeadReader;
  readonly chain: ChainConfig;
}

/** How long a page waits for the node, in milliseconds. */
const FIND_PATIENCE = 5_000;
const POOLS_PATIENCE = 1_500;
const isTrouble = (error: unknown) =>
  isNodeTrouble(error) || (error instanceof KirealError && error.code === "UPSTREAM_UNAVAILABLE");
const NO_TOKEN = ["TOKEN_NOT_FOUND", "NOT_ERC20", "BAD_DECIMALS"];

export function tokenReader({ db, client, head, chain: { uniswap } }: TokenReaderOptions): TokenReader {
  const reader = async () => new BlockReader(client, (await head()).number);

  const stored = async (token: Address): Promise<TokenFacts | null> => {
    const { address, symbol, name, decimals } = tokens;
    const [known] = await db
      .select({ address, symbol, name, decimals })
      .from(tokens)
      .where(and(eq(address, token), eq(tokens.status, "ok")));
    return known && known.decimals !== null ? { ...known, decimals: known.decimals } : null;
  };
  /** That there is no token is an answer too. It's only kept for a moment, because somebody may be about to deploy one. */
  const onChain = memo({ ttlMs: 15_000, max: 5_000 }, async (key): Promise<TokenFacts | KirealError> => {
    const token = key as Address;
    try {
      const at = await reader();
      if (!(await at.hasCode(token))) return new KirealError("TOKEN_NOT_FOUND", { token });
      const { symbol, name, decimals } = await readToken(at, token);
      return { address: token, symbol, name, decimals };
    } catch (error) {
      if (error instanceof KirealError && NO_TOKEN.includes(error.code)) return error;
      throw error;
    }
  });
  const find = async (token: Address, look?: () => void): Promise<TokenFacts> => {
    const known = await stored(token);
    if (known) return known;
    const found = await within(FIND_PATIENCE, onChain(token, look)).catch((error) => {
      if (isNodeTrouble(error)) throw new KirealError("UPSTREAM_UNAVAILABLE", {}, { cause: error });
      throw error;
    });
    if (found === null) throw new KirealError("UPSTREAM_UNAVAILABLE");
    if (found instanceof KirealError) throw found;
    return found;
  };

  /** The assets of the pools and the reports that the database knows. */
  const inDatabase = memo({ ttlMs: 10_000, max: 5_000 }, async (key): Promise<readonly QuoteAsset[]> => {
    const token = key as Address;
    const inV4 = async (asset: QuoteAsset) => {
      const others = [...quoteTokens(uniswap, asset)];
      const { currency0, currency1 } = v4Pools;
      const pool = or(
        and(eq(currency0, token), inArray(currency1, others)),
        and(eq(currency1, token), inArray(currency0, others)),
      );
      const rows = await db.select({ id: v4Pools.id }).from(v4Pools).where(pool).limit(1);
      return rows.map(() => asset);
    };
    const made = db.selectDistinct({ quote: reports.quote }).from(reports).where(eq(reports.token, token));
    const [pools, rows] = await Promise.all([Promise.all(quoteAssets(uniswap).map(inV4)), made]);
    return [...pools.flat(), ...rows.map(({ quote }) => quote)];
  });
  /** Pools of Uniswap v3 are found on the chain. */
  const inV3 = memo({ ttlMs: 30_000, max: 5_000 }, async (key): Promise<readonly QuoteAsset[]> => {
    const pools = await findV3Pools(await reader(), uniswap, key as Address);
    return pools.map(({ quote }) => quote);
  });
  const quotes = async (token: Address): Promise<readonly QuoteAsset[]> => {
    const [known, more] = await Promise.all([
      inDatabase(token),
      within(POOLS_PATIENCE, inV3(token)).catch((error) => {
        // The rest is still worth showing.
        if (!isTrouble(error)) throw error;
        return null;
      }),
    ]);
    // Nobody sells WETH for ETH, nor USDG for USDG.
    return quoteAssets(uniswap).filter(
      (asset) => (known.includes(asset) || more?.includes(asset)) && !quoteTokens(uniswap, asset).includes(token),
    );
  };
  return { find, quotes };
}
