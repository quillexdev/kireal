import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { type Database, reports, tokens } from "@kireal/db";
import { type Address, isApiCode, KirealError } from "@kireal/engine";
import { memo } from "@kireal/service-shared/memo";
import { sql } from "drizzle-orm";
import type { Context } from "hono";
import type { AppContext, AppEnv } from "../context.ts";
import { lockTotals, unlocksAhead } from "../locks.ts";
import { clientOf, RateLimiter } from "../middleware/limits.ts";
import { addressInput, answer, failures } from "../openapi.ts";
import { heavy } from "../pace.ts";
import { newestReport } from "../report.ts";
import { pageOf, statsSchema, tokenRef, tokenSchema } from "../schemas.ts";

const MAX_FOUND = 20;
/** Matches of a search that are put in order by how many reports they have. */
const MAX_COUNTED = 300;
/** Addresses that Kireal doesn't know yet, and that a client may look up on the chain in a minute. */
const LOOKUPS_PER_MINUTE = 20;
/** An explorer that fails is left alone for a while, in milliseconds. */
const EXPLORER_REST = 10_000;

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
    "Tokens that somebody has asked a report for come first, followed by those that the network's block explorer " +
    "knows, if it answers programs. On mainnet it doesn't. Anyone can give a token any name, so compare the address.",
  request: {
    query: z.object({
      q: z
        .string()
        .trim()
        .min(1)
        .max(100)
        // No text in the database has control characters, and Postgres refuses one of them.
        .regex(/^\P{Cc}*$/u),
    }),
  },
  responses: { ...answer("OK", pageOf(tokenRef)), ...failures },
});
const statsRoute = createRoute({
  method: "get",
  path: "/v1/stats",
  summary: "How much Kireal has done",
  responses: { ...answer("OK", statsSchema), ...failures },
});

export function tokenRoutes(app: OpenAPIHono<AppEnv>, context: AppContext): void {
  const { db, head, explorer, tokens: reader, log } = context;
  const lookups = new RateLimiter(LOOKUPS_PER_MINUTE);
  const find = (c: Context<AppEnv>, address: Address) =>
    reader.find(address, () => {
      if (!c.get("signed")) lookups.take(clientOf(c));
    });

  // A token can have thousands of locks, and they all have to be added up.
  const locked = memo({ ttlMs: 15_000, max: 1_000 }, async (key) => {
    const { time: asOf } = await head();
    const token = key as Address;
    const [locks, unlocks] = await Promise.all([lockTotals(db, token, asOf), unlocksAhead(db, token, asOf)]);
    return { locks, unlocks, asOf };
  });
  app.openapi(tokenRoute, async (c) => {
    const { address } = c.req.valid("param");
    const token = await find(c, address);
    const [quotes, ETH, USDG, more] = await Promise.all([
      reader.quotes(address),
      newestReport(db, address, "ETH"),
      newestReport(db, address, "USDG"),
      locked(address),
    ]);
    c.header("Cache-Control", "public, max-age=5");
    return c.json({ token, quotes: [...quotes], reports: { ETH, USDG }, ...more }, 200);
  });

  // The explorer may refuse a client that asks too much, so equal questions reach it once a minute.
  let restUntil = 0;
  let works = true;
  const elsewhere = memo({ ttlMs: 60_000, max: 1_000 }, async (q) => {
    if (!explorer) return [];
    if (Date.now() < restUntil) throw new Error("The explorer has just failed");
    try {
      const found = await explorer(q);
      works = true;
      return found;
    } catch (err) {
      restUntil = Date.now() + EXPLORER_REST;
      // An explorer that is closed to programs fails every time, and one line says as much as thousands of them.
      if (works) log.warn({ err }, "the explorer doesn't answer, so a search only finds tokens that Kireal knows");
      works = false;
      throw err;
    }
  });
  const known = memo({ ttlMs: 10_000, max: 1_000 }, (q) => heavy(() => findKnown(db, q)));
  app.openapi(searchRoute, async (c) => {
    const { q } = c.req.valid("query");
    c.header("Cache-Control", "public, max-age=10");
    const wanted = addressInput.safeParse(q);
    if (wanted.success) {
      const token = await find(c, wanted.data).catch((error) => {
        // An address without a readable token is simply not found.
        const isTrouble = ["UPSTREAM_UNAVAILABLE", "RATE_LIMITED"].includes(error.code);
        if (error instanceof KirealError && isApiCode(error.code) && !isTrouble) return null;
        throw error;
      });
      return c.json({ items: token ? [token] : [], nextCursor: null }, 200);
    }
    // Without the explorer, Kireal's own tokens are still worth showing.
    const [own, others] = await Promise.all([known(q), elsewhere(q.toLowerCase()).catch(() => [])]);
    const items = new Map(others.map((token) => [token.address, { ...token, decimals: null }]));
    for (const { address } of own) items.delete(address);
    return c.json({ items: [...own, ...items.values()].slice(0, MAX_FOUND), nextCursor: null }, 200);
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
    with found as (
      select ${tokens.address} as address, ${tokens.symbol} as symbol, ${tokens.name} as name, ${tokens.decimals} as decimals,
        ${symbol} is distinct from ${wanted} as other, starts_with(${symbol}, ${wanted}) is not true as inside
      from ${tokens}
      where ${tokens.status} = 'ok' and ${tokens.decimals} is not null
        and (starts_with(${symbol}, ${wanted}) or position(${wanted} in lower(${tokens.name})) > 0)
      order by other, inside, address limit ${MAX_COUNTED})
    select address, symbol, name, decimals from found
    order by other, inside, (select count(*) from ${reports} where ${reports.token} = found.address) desc, address
    limit ${MAX_FOUND}`);
  return rows;
}
