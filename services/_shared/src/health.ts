import { createServer, type Server } from "node:http";
import { memo } from "./memo.ts";

/** What a service needs, by name. Each check may fail, or take forever. */
export type Conditions = Readonly<Record<string, () => boolean | Promise<boolean>>>;
export interface Readiness {
  /** The service has had everything that it needs at least once. */
  readonly ok: boolean;
  /** What it has right now. */
  readonly checks: Readonly<Record<string, boolean>>;
}

const PATIENCE_MS = 3_000;
async function holds(check: Conditions[string]): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<boolean>((done) => {
    timer = setTimeout(done, PATIENCE_MS, false);
  });
  try {
    return await Promise.race([check(), late]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Answers /readyz. Railway sends nobody to a new deployment before it says yes. Afterwards it goes on asking, and
 * restarts what says no. But a restart repairs neither a node nor a database, and a service that is stopped can't serve
 * what it still has. So after the first yes, this stays with it and only tells what is missing.
 */
export function readiness(conditions: Conditions): () => Promise<Readiness> {
  let once = false;
  // Everybody can ask this, so many questions cost as much as one.
  const look = memo({ ttlMs: 2_000 }, async () =>
    Object.fromEntries(
      await Promise.all(Object.entries(conditions).map(async ([name, check]) => [name, await holds(check)] as const)),
    ),
  );
  return async () => {
    const checks = await look();
    once ||= Object.values(checks).every(Boolean);
    return { ok: once, checks };
  };
}

/** /healthz and /readyz for services without an API of their own. */
export function serveHealth(port: number, conditions: Conditions): Promise<Server> {
  const ready = readiness(conditions);
  const server = createServer(async (request, response) => {
    const path = request.url?.split("?")[0];
    const { status, body } =
      path === "/healthz"
        ? { status: 200, body: { ok: true } }
        : path === "/readyz"
          ? await ready().then((body) => ({ status: body.ok ? 200 : 503, body }))
          : { status: 404, body: { ok: false } };
    response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    response.end(JSON.stringify(body));
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    // Both IPv4 and IPv6: Railway's private network uses IPv6.
    server.listen(port, "::", () => resolve(server));
  });
}
