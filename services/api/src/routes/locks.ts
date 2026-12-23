import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { lockEvents, locks, tokens } from "@kireal/db";
import { KirealError } from "@kireal/engine";
import { and, count, desc, eq, lt, notInArray, or } from "drizzle-orm";
import type { AppContext, AppEnv } from "../context.ts";
import { describeLock } from "../locks.ts";
import { addressInput, answer, failures, paging } from "../openapi.ts";
import { unix } from "../report.ts";
import { lockDetail, lockSchema, pageOf } from "../schemas.ts";

const MAX_EVENTS = 100;
/** Counting stops here. Somebody can offer the same lock a million times. */
const MAX_COUNTED = 10_000;
/** The contract counts locks in a uint256, and the database in a bigint. */
const lockId = z.string().regex(/^[1-9]\d{0,17}$/);

const listRoute = createRoute({
  method: "get",
  path: "/v1/locks",
  summary: "Locks, the newest first",
  request: {
    query: z.object({
      token: addressInput.optional(),
      beneficiary: addressInput
        .optional()
        .openapi({ description: "Also finds locks that are offered to this address" }),
      creator: addressInput.optional(),
      ...paging,
    }),
  },
  responses: { ...answer("OK", pageOf(lockSchema)), ...failures },
});
const oneRoute = createRoute({
  method: "get",
  path: "/v1/locks/{id}",
  summary: "One lock with its history",
  request: { params: z.object({ id: z.string().regex(/^\d{1,78}$/) }) },
  responses: { ...answer("OK", lockDetail), ...failures },
});

export function lockRoutes(app: OpenAPIHono<AppEnv>, { db, head, settings, tokens: reader }: AppContext): void {
  app.openapi(listRoute, async (c) => {
    const { token, beneficiary, creator, limit, cursor } = c.req.valid("query");
    if (cursor !== undefined && !lockId.safeParse(cursor).success) throw new KirealError("BAD_REQUEST");
    const { hiddenLocks } = await settings();
    // People always find their own locks.
    const hidden = beneficiary || creator ? [] : hiddenLocks;
    const [{ time }, rows] = await Promise.all([
      head(),
      db
        .select({ lock: locks, token: { symbol: tokens.symbol, name: tokens.name, decimals: tokens.decimals } })
        .from(locks)
        .leftJoin(tokens, eq(tokens.address, locks.token))
        .where(
          and(
            token && eq(locks.token, token),
            creator && eq(locks.creator, creator),
            beneficiary && or(eq(locks.beneficiary, beneficiary), eq(locks.pendingBeneficiary, beneficiary)),
            hidden.length > 0 ? notInArray(locks.id, [...hidden]) : undefined,
            cursor === undefined ? undefined : lt(locks.id, BigInt(cursor)),
          ),
        )
        .orderBy(desc(locks.id))
        .limit(limit + 1),
    ]);
    const page = rows.slice(0, limit);
    c.header("Cache-Control", "public, max-age=10");
    return c.json(
      {
        items: page.map((row) => describeLock(row.lock, row.token, time)),
        nextCursor: rows.length > limit ? String(page.at(-1)?.lock.id) : null,
      },
      200,
    );
  });

  app.openapi(oneRoute, async (c) => {
    const { id: text } = c.req.valid("param");
    if (!lockId.safeParse(text).success) throw new KirealError("LOCK_NOT_FOUND");
    const id = BigInt(text);
    const mine = eq(lockEvents.lockId, id);
    const counted = db.select({ id: lockEvents.lockId }).from(lockEvents).where(mine).limit(MAX_COUNTED);
    const [{ time }, [lock], events, [total]] = await Promise.all([
      head(),
      db.select().from(locks).where(eq(locks.id, id)),
      db
        .select()
        .from(lockEvents)
        .where(mine)
        .orderBy(desc(lockEvents.blockNumber), desc(lockEvents.logIndex))
        .limit(MAX_EVENTS),
      db.select({ count: count() }).from(counted.as("counted")),
    ]);
    if (!lock) throw new KirealError("LOCK_NOT_FOUND");
    // A token that can't be read any more doesn't make its locks unreadable.
    const token = await reader.find(lock.token).catch(() => null);
    c.header("Cache-Control", "public, max-age=3");
    return c.json(
      {
        ...describeLock(lock, token, time),
        events: events.map((event) => ({
          kind: event.kind,
          account: event.account,
          amount: event.amount === null ? null : String(event.amount),
          tx: event.txHash,
          at: unix(event.blockTime),
        })),
        eventCount: total?.count ?? 0,
      },
      200,
    );
  });
}
