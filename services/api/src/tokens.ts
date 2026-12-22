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
import { and, eq, inArray, or } from "drizzle-orm";
import type { PublicClient } from "viem";
import type { HeadReader } from "./head.ts";
import { memo } from "./memo.ts";

export interface TokenFacts {
  readonly address: Address;
  readonly symbol: string | null;
  readonly name: string | null;
  readonly decimals: number;
}
export interface TokenReader {
  /** A token's own words, from the database or else from the chain. Fails if there is no token at the address. */
  find(token: Address): Promise<TokenFacts>;
  /** The assets that some pool pays for this token. */
  quotes(token: Address): Promise<readonly QuoteAsset[]>;
}

export interface TokenReaderOptions {
  readonly db: Database;
  readonly client: PublicClient;
  readonly head: HeadReader;
  readonly chain: ChainConfig;
}

export function tokenReader({ db, client, head, chain: { uniswap } }: TokenReaderOptions): TokenReader {
  const reader = async () => new BlockReader(client, (await head()).number);
  /** Trouble with the node gets the code that the website has a text for. */
  const fromChain = async <T>(work: Promise<T>): Promise<T> => {
    try {
      return await work;
    } catch (error) {
      if (isNodeTrouble(error)) throw new KirealError("UPSTREAM_UNAVAILABLE", {}, { cause: error });
      throw error;
    }
  };
  const find = memo({ ttlMs: 60_000, max: 5_000 }, async (key) => {
    const token = key as Address;
    const { address, symbol, name, decimals } = tokens;
    const [known] = await db
      .select({ address, symbol, name, decimals })
      .from(tokens)
      .where(and(eq(address, token), eq(tokens.status, "ok")));
    if (known && known.decimals !== null) return { ...known, decimals: known.decimals };
    const info = await fromChain(reader().then((at) => readToken(at, token)));
    return { address: token, symbol: info.symbol, name: info.name, decimals: info.decimals };
  });

  const quotes = memo({ ttlMs: 30_000, max: 5_000 }, async (key): Promise<readonly QuoteAsset[]> => {
    const token = key as Address;
    const assets = quoteAssets(uniswap);
    const found = new Set<QuoteAsset>();
    const inV4 = async (asset: QuoteAsset) => {
      const others = [...quoteTokens(uniswap, asset)];
      const { currency0, currency1 } = v4Pools;
      const pool = or(
        and(eq(currency0, token), inArray(currency1, others)),
        and(eq(currency1, token), inArray(currency0, others)),
      );
      const [row] = await db.select({ id: v4Pools.id }).from(v4Pools).where(pool).limit(1);
      if (row) found.add(asset);
    };
    const inReports = async () => {
      const rows = await db.selectDistinct({ quote: reports.quote }).from(reports).where(eq(reports.token, token));
      for (const { quote } of rows) found.add(quote);
    };
    const inV3 = async () => {
      const pools = await findV3Pools(await reader(), uniswap, token);
      for (const { quote } of pools) found.add(quote);
    };
    await Promise.all([
      ...assets.map(inV4),
      inReports(),
      inV3().catch((error) => {
        // The rest is still worth showing.
        if (!isNodeTrouble(error)) throw error;
      }),
    ]);
    return assets.filter((asset) => found.has(asset));
  });
  return { find, quotes };
}
