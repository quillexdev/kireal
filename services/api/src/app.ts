import { OpenAPIHono } from "@hono/zod-openapi";
import { isApiCode, KirealError } from "@kireal/engine";
import { checkReadiness } from "@kireal/service-shared/health";
import { bodyLimit } from "hono/body-limit";
import { compress } from "hono/compress";
import { HTTPException } from "hono/http-exception";
import type { AppContext, AppEnv } from "./context.ts";
import { describeApiError } from "./errors.ts";
import { cors } from "./middleware/cors.ts";
import { limit, RateLimiter } from "./middleware/limits.ts";
import { security } from "./middleware/security.ts";
import { describeApi } from "./openapi.ts";
import { configRoutes } from "./routes/config.ts";
import { launchRoutes } from "./routes/launch.ts";
import { lockRoutes } from "./routes/locks.ts";
import { reportRoutes } from "./routes/reports.ts";
import { statusRoutes } from "./routes/status.ts";
import { tokenRoutes } from "./routes/tokens.ts";

const REQUESTS_PER_MINUTE = 120;
const MAX_BODY_BYTES = 4_096;

export function createApp(context: AppContext): OpenAPIHono<AppEnv> {
  const { log } = context;
  const refuse = () => {
    throw new KirealError("BAD_REQUEST");
  };
  const app = new OpenAPIHono<AppEnv>({ defaultHook: (result) => (result.success ? undefined : refuse()) });

  app.use(security(log));
  app.get("/healthz", (c) => c.json({ ok: true }));
  app.get("/readyz", async (c) => {
    const result = await checkReadiness(context.ready);
    c.header("Cache-Control", "no-store");
    return c.json(result, result.ok ? 200 : 503);
  });

  app.use("/v1/*", cors(context.webOrigin));
  app.use("/v1/*", limit(new RateLimiter(REQUESTS_PER_MINUTE), context.secret));
  app.use("/v1/*", bodyLimit({ maxSize: MAX_BODY_BYTES, onError: refuse }));
  app.use("/v1/*", compress());
  configRoutes(app, context);
  reportRoutes(app, context);
  tokenRoutes(app, context);
  lockRoutes(app, context);
  statusRoutes(app, context);
  launchRoutes(app, context);
  describeApi(app, context.publicUrl);

  app.notFound((c) => {
    const { status, body } = describeApiError("NOT_FOUND", c.get("requestId"));
    c.header("Cache-Control", "no-store");
    return c.json(body, status);
  });
  app.onError((error, c) => {
    const requestId = c.get("requestId");
    // Hono itself refuses a body that isn't JSON.
    const known = error instanceof HTTPException && error.status < 500 ? new KirealError("BAD_REQUEST") : error;
    const { code, detail } =
      known instanceof KirealError && isApiCode(known.code)
        ? { code: known.code, detail: known.detail }
        : { code: "INTERNAL" as const, detail: {} };
    const { status, body } = describeApiError(code, requestId, detail);
    if (status >= 500) log.error({ err: error, requestId }, "a request failed");
    c.header("Cache-Control", "no-store");
    if (code === "RATE_LIMITED") c.header("Retry-After", String(detail.seconds));
    return c.json(body, status);
  });
  return app;
}
