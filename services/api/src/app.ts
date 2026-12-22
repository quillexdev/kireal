import { randomUUID } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { isApiCode, KirealError } from "@kireal/engine";
import { checkReadiness } from "@kireal/service-shared/health";
import type { AppContext, AppEnv } from "./context.ts";
import { describeApiError } from "./errors.ts";
import { configRoutes } from "./routes/config.ts";

export function createApp(context: AppContext): OpenAPIHono<AppEnv> {
  const { log } = context;
  const app = new OpenAPIHono<AppEnv>({
    defaultHook: (result) => {
      if (!result.success) throw new KirealError("BAD_REQUEST");
    },
  });

  app.use(async (c, next) => {
    const requestId = randomUUID();
    const started = performance.now();
    c.set("requestId", requestId);
    await next();
    c.header("X-Request-Id", requestId);
    c.header("Strict-Transport-Security", "max-age=63072000; includeSubDomains");
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Content-Security-Policy", "default-src 'none'");
    const { pathname } = new URL(c.req.url);
    // Railway asks for these two all the time.
    if (pathname === "/healthz" || pathname === "/readyz") return;
    const ms = Math.round(performance.now() - started);
    log.info({ requestId, method: c.req.method, path: pathname, status: c.res.status, ms }, "request");
  });

  app.get("/healthz", (c) => c.json({ ok: true }));
  app.get("/readyz", async (c) => {
    const result = await checkReadiness(context.ready);
    c.header("Cache-Control", "no-store");
    return c.json(result, result.ok ? 200 : 503);
  });
  configRoutes(app, context);

  app.notFound((c) => {
    const { status, body } = describeApiError("NOT_FOUND", c.get("requestId"));
    return c.json(body, status);
  });
  app.onError((error, c) => {
    const requestId = c.get("requestId");
    const known = error instanceof KirealError && isApiCode(error.code) ? error : null;
    const { status, body } = describeApiError(
      known && isApiCode(known.code) ? known.code : "INTERNAL",
      requestId,
      known?.detail,
    );
    if (status >= 500) log.error({ err: error, requestId }, "a request failed");
    return c.json(body, status);
  });
  return app;
}
