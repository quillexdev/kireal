import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { ETH, quoteAssets } from "@kireal/chain";
import { SIZES } from "@kireal/engine";
import { VERSION } from "@kireal/service-shared/version";
import type { AppContext, AppEnv } from "../context.ts";
import { answer, failures } from "../openapi.ts";

const address = z.string().regex(/^0x[0-9a-f]{40}$/);
const configSchema = z
  .object({
    env: z.enum(["rehearsal", "staging", "production"]),
    chainId: z.int(),
    contracts: z.object({ math: address, locks: address, reports: address }),
    uniswap: z.object({
      v2Factory: address.nullable(),
      v3Factory: address,
      v3Quoter: address,
      poolManager: address,
      stateView: address,
      v4Quoter: address,
      multicall: address,
      weth: address,
      usdg: address.nullable(),
    }),
    contractsReady: z.boolean().openapi({ description: "Kireal's three contracts exist at the addresses above." }),
    locksOpen: z.boolean().openapi({ description: "The website offers new locks and anchors." }),
    locksOpenSince: z
      .int()
      .nullable()
      .openapi({ description: "When that began, in Unix seconds. Null while it isn't so, or on a test network." }),
    newLocksPaused: z.boolean().openapi({
      description: "The website doesn't offer new locks for now. Existing ones work as before.",
    }),
    siteOpen: z.boolean(),
    notice: z
      .object({ text: z.string(), since: z.int() })
      .nullable()
      .openapi({ description: "What every page of the website says first, and since when, in Unix seconds" }),
    quotes: z.array(z.object({ asset: z.enum(["ETH", "USDG"]), address, decimals: z.int() })),
    sizes: z.array(z.int()).openapi({ description: "Sale sizes in basis points of the sellable supply." }),
    explorerUrl: z.string().nullable(),
    version: z.string(),
    commit: z.string(),
  })
  .openapi("Config");

const route = createRoute({
  method: "get",
  path: "/v1/config",
  summary: "Networks, contract addresses and what is open",
  responses: { ...answer("OK", configSchema), ...failures },
});

export function configRoutes(app: OpenAPIHono<AppEnv>, context: AppContext): void {
  const { chain, contracts, watch, settings } = context;
  const quotes = quoteAssets(chain.uniswap).map((asset) =>
    asset === "ETH"
      ? { asset, address: ETH as string, decimals: 18 }
      : { asset, address: chain.uniswap.usdg as string, decimals: 6 },
  );
  app.openapi(route, async (c) => {
    const { siteOpen, locksOpen, locksOpenSince, newLocksPaused, notice } = await settings();
    c.header("Cache-Control", "public, max-age=5");
    return c.json(
      {
        env: context.env,
        chainId: chain.chainId,
        contracts: { ...contracts },
        uniswap: { ...chain.uniswap },
        contractsReady: watch.ready,
        locksOpen: watch.ready && locksOpen,
        locksOpenSince: watch.ready && locksOpen ? locksOpenSince : null,
        newLocksPaused,
        siteOpen,
        notice,
        quotes,
        sizes: [...SIZES],
        explorerUrl: context.explorerUrl,
        version: VERSION,
        commit: context.commit,
      },
      200,
    );
  });
}
