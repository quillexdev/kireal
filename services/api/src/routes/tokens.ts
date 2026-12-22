import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { type Database, reports, tokens } from "@kireal/db";
import { type Address, isApiCode, KirealError } from "@kireal/engine";
import { sql } from "drizzle-orm";
import type { AppContext, AppEnv } from "../context.ts";
import { lockTotals, unlocksAhead } from "../locks.ts";
import { memo } from "../memo.ts";
import { addressInput, answer, failures } from "../openapi.ts";
import { newestReport } from "../report.ts";
import { pageOf, statsSchema, tokenRef, tokenSchema } from "../schemas.ts";

const MAX_FOUND = 20;

const tokenRoute = createRoute({
  method: "get",
  path: "/v1/tokens/{address}",
  summary: "A token, its newest reports and its locks",
  request: { params: z.object({ address: addressInput }) },
  responses: { ...answer("OK", tokenSchema), ...failures },
});
const searchRoute = createRoute({
  method: "get",
  path: "/v1/search",
  summary: "Find a token by address, symbol or name",
  description:
    "Tokens that somebody has asked a report for come first, then those that the network's explorer knows. Anyone can " +
    "give a token any name, so compare the address.",
  request: { query: z.object({ q: z.string().trim().min(1).max(100) }) },
  responses: { ...answer("OK", pageOf(tokenRef)), ...failures },
});
const statsRoute = createRoute({
  method: "get",
  path: "/v1/stats",
  summary: "How much Kireal has done",
  responses: { ...answer("OK", statsSchema), ...failures },
});

export function tokenRoutes(app: OpenAPIHono<AppEnv>, context: AppContext): void {
  const { db, head, explorer, tokens: reader } = context;

  app.openapi(tokenRoute, async (c) => {
    const { address } = c.req.valid("param");
    const { time } = await head();
    const [token, quotes, ETH, USDG, locks, unlocks] = await Promise.all([
      reader.find(address),
      reader.quotes(address),
      newestReport(db, address, "ETH"),
      newestReport(db, address, "USDG"),
      lockTotals(db, address, time),
      unlocksAhead(db, address, time),
    ]);
    c.header("Cache-Control", "public, max-age=5");
    return c.json({ token, quotes: [...quotes], reports: { ETH, USDG }, locks, unlocks, asOf: time }, 200);
  });

  // The explorer may refuse a client that asks too much, so equal questions reach it once a minute.
  const elsewhere = memo({ ttlMs: 60_000, max: 1_000 }, async (q) => (explorer ? explorer(q) : []));
  app.openapi(searchRoute, async (c) => {
    const { q } = c.req.valid("query");
    c.header("Cache-Control", "public, max-age=10");
    const wanted = addressInput.safeParse(q);
    if (wanted.success) {
      const token = await reader.find(wanted.data).catch((error) => {
        // An address without a readable token is simply not found.
        if (error instanceof KirealError && isApiCode(error.code) && error.code !== "UPSTREAM_UNAVAILABLE") return null;
        throw error;
      });
      return c.json({ items: token ? [token] : [], nextCursor: null }, 200);
    }
    const [known, others] = await Promise.all([findKnown(db, q), elsewhere(q.toLowerCase())]);
    const seen = new Set(known.map(({ address }) => address));
    const items = [
      ...known,
      ...others.filter(({ address }) => !seen.has(address)).map((token) => ({ ...token, decimals: null })),
    ];
    return c.json({ items: items.slice(0, MAX_FOUND), nextCursor: null }, 200);
  });

  const stats = memo({ ttlMs: 10_000 }, async () => {
    const { rows } = await db.execute<z.infer<typeof statsSchema>>(sql`select
      (select count(*) from reports)::int as reports,
      (select count(distinct token) from reports)::int as tokens,
      (select count(*) from locks where released < total)::int as "activeLocks"`);
    return statsSchema.parse(rows[0]);
  });
  app.openapi(statsRoute, async (c) => {
    c.header("Cache-Control", "public, max-age=10");
    return c.json(await stats(), 200);
  });
}

/** An exact symbol first, then symbols that begin like it, then names that contain it. */
async function findKnown(db: Database, text: string) {
  const symbol = sql`lower(${tokens.symbol})`;
  const wanted = sql`lower(${text})`;
  const { rows } = await db.execute<{
    address: Address;
    symbol: string | null;
    name: string | null;
    decimals: number;
  }>(sql`
    select ${tokens.address} as address, ${tokens.symbol} as symbol, ${tokens.name} as name, ${tokens.decimals} as decimals
    from ${tokens}
    where ${tokens.status} = 'ok' and ${tokens.decimals} is not null
      and (starts_with(${symbol}, ${wanted}) or position(${wanted} in lower(${tokens.name})) > 0)
    order by ${symbol} is distinct from ${wanted}, starts_with(${symbol}, ${wanted}) is not true,
      (select count(*) from ${reports} where ${reports.token} = ${tokens.address}) desc, ${tokens.address}
    limit ${MAX_FOUND}`);
  return rows;
}
