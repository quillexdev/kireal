import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { heartbeats } from "@kireal/db";
import { toJson } from "@kireal/service-shared/json";
import { scrub } from "@kireal/service-shared/log";
import { sleep } from "@kireal/service-shared/shutdown";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { OpsContext } from "../context.ts";

const MINUTE = 60_000;
/** These write a sign of life into the database twice a minute. */
const BEATING = ["indexer", "reporter"] as const;
const LATE_SECONDS = 180;
/** A deployment takes a service away for a moment. Only one that is missing this many times in a row is down. */
const LOOKS = 3;
/** If nobody has looked for so long, nobody knows whether a service was there in between. */
const FORGOTTEN_MS = 60 * MINUTE;

type Service = (typeof BEATING)[number] | "api" | "database";
/** Why a service seems to be down, or null if it's there. One that nobody can ask about isn't in it. */
type Look = Partial<Record<Service, string | null>>;

const outageSchema = z.object({
  /** How many times in a row the service was missing. */
  looks: z.number(),
  /** For people. The other times here are those of `Date.now()`. */
  since: z.string(),
  /** When people were told last. */
  toldAt: z.number().nullable(),
});
const memorySchema = z.object({ lookedAt: z.number(), outages: z.record(z.string(), outageSchema) });
type Memory = z.infer<typeof memorySchema>;

/**
 * Looks at the other services every five minutes, and raises SERVICE_DOWN for each one that is away: once for each
 * outage, and again every day while it lasts. It never fails, and it doesn't need the database. If that is the one
 * that is down, the alarm still reaches the log and the webhook.
 *
 * An autopilot that loses its database ends, and each one after it waits for the database in vain and ends as well. So
 * this has to start before that wait, and what it knows is on the volume: none of them lives long enough for three looks.
 *
 * Nothing else runs all the time and has the webhook, so it also sends the messages of all services that nobody has got.
 */
export async function watchServices(
  context: OpsContext,
  { everyMs = 5 * MINUTE, againMs = 24 * 60 * MINUTE } = {},
): Promise<void> {
  const { alarms, life, log } = context;
  const last = await recall(context);
  const outages = new Map(Object.entries(last.outages));
  for (let wait = last.lookedAt + everyMs - Date.now(); ; wait = everyMs) {
    await sleep(Math.min(Math.max(0, wait), everyMs), life.signal);
    if (life.signal.aborted) return;
    const [beats, api] = await Promise.all([lookAtHeartbeats(context), lookAtApi(context)]);
    // Whatever failed because this process has to stop says nothing about the others.
    if (life.signal.aborted) return;
    for (const [service, reason] of Object.entries({ ...beats, api })) {
      const outage = outages.get(service) ?? { looks: 0, since: new Date().toISOString(), toldAt: null };
      const { since } = outage;
      if (reason === null) {
        if (outage.looks >= LOOKS) log.info({ service, since }, "a service is back");
        outages.delete(service);
        continue;
      }
      outage.looks++;
      outages.set(service, outage);
      const isTold = outage.toldAt !== null && Date.now() - outage.toldAt < againMs;
      if (outage.looks < LOOKS || isTold) continue;
      if (await alarms.raise("SERVICE_DOWN", { service, reason, since }, service)) outage.toldAt = Date.now();
    }
    await remember(context, { lookedAt: Date.now(), outages: Object.fromEntries(outages) });
    await alarms.sendAgain();
  }
}

const fileOf = ({ env }: OpsContext) => join(env.DATA_DIR, "watch.json");

async function recall(context: OpsContext): Promise<Memory> {
  const nothing = { lookedAt: 0, outages: {} };
  try {
    const memory = memorySchema.parse(JSON.parse(await readFile(fileOf(context), "utf8")));
    return Date.now() - memory.lookedAt < FORGOTTEN_MS ? memory : nothing;
  } catch {
    // The first process of all finds nothing. Any other one can find out again what was in the file.
    return nothing;
  }
}

async function remember(context: OpsContext, memory: Memory): Promise<void> {
  const file = fileOf(context);
  try {
    // A process that is killed in the middle of this leaves the old one whole.
    await writeFile(`${file}.new`, toJson(memory));
    await rename(`${file}.new`, file);
  } catch (err) {
    context.log.warn({ err }, "couldn't write down which services are away");
  }
}

async function lookAtHeartbeats({ database: { db } }: OpsContext): Promise<Look> {
  try {
    const age = sql<number>`extract(epoch from now() - ${heartbeats.at})::integer`;
    const rows = await db.select({ service: heartbeats.service, age }).from(heartbeats);
    const look: Look = { database: null };
    for (const service of BEATING) {
      const seconds = rows.find((row) => row.service === service)?.age;
      if (seconds === undefined) look[service] = "It has never written a sign of life";
      else look[service] = seconds > LATE_SECONDS ? `Its last sign of life is ${seconds} seconds old` : null;
    }
    return look;
  } catch (error) {
    // Without it, nobody knows how the other two are.
    return { database: `It doesn't answer: ${reasonOf(error)}` };
  }
}

async function lookAtApi({ env, life }: OpsContext): Promise<string | null> {
  try {
    const signal = AbortSignal.any([life.signal, AbortSignal.timeout(10_000)]);
    const answer = await fetch(`${env.PUBLIC_API_URL}/readyz`, { signal });
    await answer.body?.cancel();
    return answer.ok ? null : `It answers ${answer.status}`;
  } catch (error) {
    return `It doesn't answer: ${reasonOf(error)}`;
  }
}

/** The outer errors only say what was tried. If a host has several addresses, the innermost one has no text either. */
function reasonOf(error: unknown): string {
  let inner = error;
  while (inner instanceof Error && inner.cause instanceof Error) inner = inner.cause;
  const { message, code } = inner as { readonly message?: string; readonly code?: string };
  return scrub(message || code || "unknown").slice(0, 300);
}
