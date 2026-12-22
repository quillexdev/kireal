import { createRoute, type OpenAPIHono } from "@hono/zod-openapi";
import { settings } from "@kireal/db";
import { KirealError } from "@kireal/engine";
import { LAUNCH_KEY, launchSchema } from "@kireal/service-shared/launch";
import { eq } from "drizzle-orm";
import type { AppContext, AppEnv } from "../context.ts";
import { answer, failures } from "../openapi.ts";

const route = createRoute({
  method: "get",
  path: "/v1/launch",
  summary: "How far the deployment of the contracts is",
  responses: { ...answer("OK", launchSchema.openapi("Launch")), ...failures },
});

export function launchRoutes(app: OpenAPIHono<AppEnv>, { env, db }: AppContext): void {
  const read = async () => {
    const [row] = await db.select().from(settings).where(eq(settings.key, LAUNCH_KEY));
    if (!row) throw new KirealError("NOT_FOUND");
    return row.value;
  };
  if (env !== "production") {
    app.openapi(route, async (c) => {
      c.header("Cache-Control", "public, max-age=5");
      return c.json(launchSchema.parse(await read()), 200);
    });
  }
  // Staging and production tell each other how far they are. To everybody else this doesn't exist.
  app.get("/v1/internal/launch", async (c) => {
    if (!c.get("signed")) throw new KirealError("NOT_FOUND");
    c.header("Cache-Control", "no-store");
    return c.json(await read(), 200);
  });
}
