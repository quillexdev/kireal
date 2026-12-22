import { createRoute, type OpenAPIHono } from "@hono/zod-openapi";
import { readBlock } from "@kireal/chain";
import { chainCursors, heartbeats } from "@kireal/db";
import { memo } from "@kireal/service-shared/memo";
import { percentRead } from "@kireal/service-shared/progress";
import { OWN_FAILURES } from "@kireal/service-shared/report";
import { inArray, sql } from "drizzle-orm";
import verdict from "../../../../engine/verdict.json" with { type: "json" };
import type { AppContext, AppEnv } from "../context.ts";
import type { Head } from "../head.ts";
import { answer, failures } from "../openapi.ts";
import { heavy } from "../pace.ts";
import { unix } from "../report.ts";
import { type Status, statusSchema, verdictSchema } from "../schemas.ts";

const DELAYED_SECONDS = 3 * 60;
const DOWN_SECONDS = 15 * 60;
const INDEX_DELAYED_SECONDS = 120;
const NAMES = ["api", "indexer", "reporter"] as const;

const route = createRoute({
  method: "get",
  path: "/v1/status",
  summary: "Whether everything works, and what was checked",
  responses: { ...answer("OK", statusSchema), ...failures },
});

export function statusRoutes(app: OpenAPIHono<AppEnv>, { db, client, chain, head, watch, log }: AppContext): void {
  const engine = verdictSchema.parse(verdict);

  // These two look at every report of a day, so they're asked less often.
  const lastDay = memo({ ttlMs: 60_000 }, async () => {
    const since = sql`now() - interval '24 hours'`;
    const { rows } = await heavy(() =>
      db.execute<NonNullable<Status["last24h"]>>(sql`
      with made as (select checks, (meta -> 'ms' ->> 'total')::int as ms from reports where created_at > ${since}),
        legs as (select leg ->> 'result' as result from made, jsonb_array_elements(checks) as leg)
      select (select count(*) from made)::int as reports,
        (select round((percentile_cont(0.5) within group (order by ms) / 1000)::numeric, 1)::float8 from made)
          as "medianSeconds",
        (select count(*) from legs where result = 'match')::int as "checksMatched",
        (select count(*) from legs where result <> 'unavailable')::int as "checksRun",
        (select count(*) from report_failures where at > ${since} and code in ${OWN_FAILURES})::int as failed`),
    );
    return rows[0] ?? null;
  });
  const recomputed = memo({ ttlMs: 60_000 }, async () => {
    const { rows } = await db.execute<NonNullable<Status["recompute"]>>(sql`
      select coalesce(sum((summary ->> 'matched')::int), 0)::int as matched, coalesce(sum((summary ->> 'run')::int), 0)::int as run
      from ops_runs where command = 'recompute-audit' and finished_at > now() - interval '30 days'`);
    return rows[0] ?? null;
  });

  /** How many seconds the slowest index is behind the chain. */
  const indexLag = async (cursors: (typeof chainCursors.$inferSelect)[], newest: Head) => {
    // Until Kireal's contracts exist, there is only one thing to index.
    const wanted = cursors.filter(({ stream }) => stream === "v4-pools" || watch.ready);
    const [slowest] = wanted.sort((a, b) => (a.headBlock < b.headBlock ? -1 : 1));
    if (!slowest) return Number.POSITIVE_INFINITY;
    const sinceUpdate = Date.now() / 1000 - unix(slowest.updatedAt);
    // The indexer's node can be a little ahead of this one, which then doesn't have that block yet.
    if (!newest.fresh || slowest.headBlock >= newest.number) return sinceUpdate;
    const { timestamp } = await readBlock(client, slowest.headBlock);
    return Math.max(newest.time - Number(timestamp), sinceUpdate);
  };

  const measure = async (): Promise<Status> => {
    const newest = await head();
    const [beats, cursors, last24h, recompute] = await Promise.all([
      db
        .select()
        .from(heartbeats)
        .where(inArray(heartbeats.service, [...NAMES])),
      db.select().from(chainCursors),
      lastDay(),
      recomputed(),
    ]);
    const lag = await indexLag(cursors, newest).catch((err) => {
      log.warn({ err }, "couldn't tell how far the index is");
      return Number.POSITIVE_INFINITY;
    });
    const services = NAMES.map((name): Status["services"][number] => {
      const beat = beats.find(({ service }) => service === name);
      const age = beat ? Date.now() / 1000 - unix(beat.at) : Number.POSITIVE_INFINITY;
      const slow = (name === "indexer" && lag > INDEX_DELAYED_SECONDS) || (name === "api" && !newest.fresh);
      const state = age > DOWN_SECONDS ? "down" : age > DELAYED_SECONDS || slow ? "delayed" : "ok";
      return { name, state, lastSeen: beat ? unix(beat.at) : null, version: beat?.version ?? null };
    });
    const has = (state: string) => services.some((service) => service.state === state);
    const pools = cursors.find(({ stream }) => stream === "v4-pools");
    return {
      overall: has("down") ? "down" : has("delayed") ? "delayed" : "operational",
      chainId: chain.chainId,
      latestBlock: String(newest.number),
      services,
      v4IndexPercent: pools ? percentRead(pools.firstBlock, pools.headBlock, newest.number) : 0,
      engine,
      last24h,
      recompute,
    };
  };
  /** Nothing works without the database, and nobody can look up since when. */
  const down = async (): Promise<Status> => ({
    overall: "down",
    chainId: chain.chainId,
    latestBlock: await head().then(
      ({ number }) => String(number),
      () => null,
    ),
    services: NAMES.map((name) => ({ name, state: "down", lastSeen: null, version: null })),
    v4IndexPercent: null,
    engine,
    last24h: null,
    recompute: null,
  });
  const status = memo({ ttlMs: 10_000 }, () =>
    measure().catch((err) => {
      log.error({ err }, "couldn't measure the status");
      return down();
    }),
  );
  app.openapi(route, async (c) => {
    c.header("Cache-Control", "public, max-age=10");
    return c.json(await status(), 200);
  });
}
