import { alarmMessages } from "@kireal/db";
import type { AlarmName } from "@kireal/service-shared/alarms";
import { and, eq, lt, sql } from "drizzle-orm";
import type { OpsContext } from "../context.ts";

/**
 * Raises an alarm about something that lasts, and repeats it only after a day. `about` says which one it is, such as a
 * job. The database remembers it next to the messages of all alarms, so a new process doesn't begin again.
 */
export async function raiseDaily(
  { alarms, database: { db } }: Pick<OpsContext, "alarms" | "database">,
  name: AlarmName,
  detail: Readonly<Record<string, unknown>>,
  about: string,
): Promise<void> {
  const daily = `${about}, once a day`;
  const claimed = await db
    .insert(alarmMessages)
    .values({ name, about: daily })
    .onConflictDoUpdate({
      target: [alarmMessages.name, alarmMessages.about],
      set: { sentAt: sql`now()` },
      setWhere: lt(alarmMessages.sentAt, sql`now() - interval '1 day'`),
    })
    .returning({ about: alarmMessages.about });
  if (claimed.length === 0 || (await alarms.raise(name, detail, about))) return;
  // Nobody knows about it yet, so whoever notices it next may try again.
  await db.delete(alarmMessages).where(and(eq(alarmMessages.name, name), eq(alarmMessages.about, daily)));
}
