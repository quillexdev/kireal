import { KirealError } from "@kireal/engine";
import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../context.ts";

/** Every site may read. Only Kireal's own site, and programs that aren't a browser, may ask for a report. */
export function cors(webOrigin: string): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const origin = c.req.header("Origin");
    if (c.req.method === "OPTIONS") {
      const wanted = c.req.header("Access-Control-Request-Method");
      const allowed = wanted === "GET" || (wanted === "POST" && origin === webOrigin);
      if (!allowed) return c.body(null, 204);
      return c.body(null, 204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": wanted,
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Max-Age": "86400",
      });
    }
    // A form or a plain text body needs no permission from the browser, so this is checked here too.
    if (c.req.method === "POST" && origin !== undefined && origin !== webOrigin) throw new KirealError("BAD_REQUEST");
    await next();
    c.header("Access-Control-Allow-Origin", "*");
    c.header("Access-Control-Expose-Headers", "X-Request-Id, Retry-After");
    return undefined;
  };
}
