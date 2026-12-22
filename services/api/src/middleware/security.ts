import { randomUUID } from "node:crypto";
import type { Log } from "@kireal/service-shared/log";
import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../context.ts";

/** Gives every request an ID, adds the security headers of docs/07 section 4 and writes one line in the log. */
export function security(log: Log): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const requestId = randomUUID();
    const started = performance.now();
    c.set("requestId", requestId);
    await next();
    c.header("X-Request-Id", requestId);
    c.header("Strict-Transport-Security", "max-age=63072000; includeSubDomains");
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Content-Security-Policy", "default-src 'none'");
    // Railway asks for these two all the time.
    if (c.req.path === "/healthz" || c.req.path === "/readyz") return;
    const ms = Math.round(performance.now() - started);
    log.info({ requestId, method: c.req.method, path: c.req.path, status: c.res.status, ms }, "request");
  };
}
