import pg from "pg";

/** Numbers of the advisory locks, all in one place so that they can't collide. */
export const LOCKS = { migrate: 7_301, indexer: 7_302, autopilot: 7_303 } as const;

export interface HeldLock {
  release(): Promise<void>;
}

/**
 * Waits for an advisory lock and keeps it on its own connection, because Postgres ties the lock to a session. When a
 * new deployment starts while the old one still runs, the new one waits here. `onLost` is called if the connection
 * breaks: from then on another process may hold the lock, so the caller has to stop at once.
 */
export async function holdLock(
  url: string,
  lock: number,
  { signal, onLost, retryMs = 2_000 }: { signal: AbortSignal; onLost: (error: Error) => void; retryMs?: number },
): Promise<HeldLock> {
  const client = new pg.Client({
    connectionString: url,
    application_name: `lock ${lock}`,
    connectionTimeoutMillis: 10_000,
    query_timeout: 15_000,
    keepAlive: true,
  });
  let state: "waiting" | "held" | "ended" = "waiting";
  const lost = (error: Error) => {
    const wasHeld = state === "held";
    state = "ended";
    clearInterval(pulse);
    if (wasHeld) onLost(error);
  };
  // A dead network can keep a socket open for minutes, so the connection is also used regularly.
  const pulse = setInterval(() => {
    if (state === "held") client.query("select 1").catch(lost);
  }, 20_000);
  client.on("error", lost);
  client.on("end", () => lost(new Error("The connection that held the lock was closed")));
  const end = async () => {
    state = "ended";
    clearInterval(pulse);
    await client.end().catch(() => {});
  };
  try {
    await client.connect();
    for (;;) {
      signal.throwIfAborted();
      const { rows } = await client.query<{ held: boolean }>("select pg_try_advisory_lock($1) as held", [lock]);
      if (rows[0]?.held) break;
      await new Promise((done) => setTimeout(done, retryMs));
    }
  } catch (error) {
    await end();
    throw error;
  }
  state = "held";
  return { release: end };
}
