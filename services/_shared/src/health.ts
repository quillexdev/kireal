import { createServer, type Server } from "node:http";

/** Named conditions. A service is ready when all of them hold. */
export type Readiness = () => Promise<Readonly<Record<string, boolean>>>;

/** Answers a readiness check within three seconds, whatever the things it asks about do. */
export async function checkReadiness(ready: Readiness): Promise<{ ok: boolean; checks: Record<string, boolean> }> {
  const checks = await Promise.race([
    ready().catch(() => ({ check: false })),
    new Promise<Record<string, boolean>>((done) => setTimeout(done, 3_000, { answered: false }).unref()),
  ]);
  return { ok: Object.values(checks).every(Boolean), checks: { ...checks } };
}

/** /healthz and /readyz for services without an API of their own. */
export function serveHealth(port: number, ready: Readiness): Promise<Server> {
  const server = createServer(async (request, response) => {
    const path = request.url?.split("?")[0];
    const { status, body } =
      path === "/healthz"
        ? { status: 200, body: { ok: true } }
        : path === "/readyz"
          ? await checkReadiness(ready).then((body) => ({ status: body.ok ? 200 : 503, body }))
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
