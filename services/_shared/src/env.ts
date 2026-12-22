import { type ChainConfig, type KirealContracts, MAINNET } from "@kireal/chain";
import type { Address } from "@kireal/engine";
import { z } from "zod";

const address = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .transform((value) => value.toLowerCase() as Address);
const url = z.url({ protocol: /^https?$/ }).transform((value) => value.replace(/\/+$/, ""));
/** URLs separated by commas, the preferred one first. */
const urls = z
  .string()
  .transform((value) => value.split(",").map((part) => part.trim()))
  .pipe(z.array(url).min(1));

/** The variables of docs/11 section 7, by topic. Each service asks for the ones it needs. */
export const serviceVars = {
  APP_ENV: z.enum(["rehearsal", "staging", "production"]),
  APP_COMMIT: z.string().regex(/^[0-9a-f]{40}$/),
  CHAIN_ID: z.coerce.number().int().positive(),
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//),
  PORT: z.coerce.number().int().min(1).max(65_535).default(8080),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
};
export const chainVars = {
  RPC_URLS_A: urls,
  UNISWAP_V2_FACTORY: address.optional(),
  UNISWAP_V3_FACTORY: address,
  UNISWAP_V3_QUOTER: address,
  UNISWAP_V4_POOL_MANAGER: address,
  UNISWAP_V4_STATE_VIEW: address,
  UNISWAP_V4_QUOTER: address,
  UNISWAP_MULTICALL: address,
  WETH_ADDRESS: address,
  USDG_ADDRESS: address.optional(),
  MATH_ADDRESS: address,
  LOCKS_ADDRESS: address,
  REPORTS_ADDRESS: address,
};
/** The size of Postgres' volume (docs/11 section 2). */
export const volumeVars = { DATABASE_VOLUME_BYTES: z.coerce.number().int().positive().default(5_000_000_000) };
/** Without a second source, reports are still published, but they say so. */
export const secondSourceVars = { RPC_URLS_B: urls.optional() };
export const variable = { address, url, urls };

/** Names the variables that are wrong. Their values could be secrets, so they're never repeated. */
export class EnvError extends Error {
  constructor(readonly names: readonly string[]) {
    super(`These variables are missing or invalid: ${names.join(", ")}`);
    this.name = "EnvError";
  }
}

export function readEnv<T extends z.ZodRawShape>(
  shape: T,
  source: Readonly<Record<string, string | undefined>> = process.env,
): z.output<z.ZodObject<T>> {
  // Railway stores "no value" as an empty string.
  const input = Object.fromEntries(Object.entries(source).filter(([, value]) => value !== undefined && value !== ""));
  const parsed = z.object(shape).safeParse(input);
  if (parsed.success) return parsed.data;
  throw new EnvError([...new Set(parsed.error.issues.map((issue) => String(issue.path[0])))].sort());
}

type ChainEnv = z.output<z.ZodObject<typeof serviceVars & typeof chainVars>>;
/** The chain that this environment works with. Production only accepts the official addresses, and nothing else does. */
export function readChain(env: Pick<ChainEnv, "APP_ENV" | "CHAIN_ID" | keyof typeof chainVars>): {
  config: ChainConfig;
  contracts: KirealContracts;
} {
  const uniswap = {
    v2Factory: env.UNISWAP_V2_FACTORY ?? null,
    v3Factory: env.UNISWAP_V3_FACTORY,
    v3Quoter: env.UNISWAP_V3_QUOTER,
    poolManager: env.UNISWAP_V4_POOL_MANAGER,
    stateView: env.UNISWAP_V4_STATE_VIEW,
    v4Quoter: env.UNISWAP_V4_QUOTER,
    multicall: env.UNISWAP_MULTICALL,
    weth: env.WETH_ADDRESS,
    usdg: env.USDG_ADDRESS ?? null,
  };
  const names = {
    v2Factory: "UNISWAP_V2_FACTORY",
    v3Factory: "UNISWAP_V3_FACTORY",
    v3Quoter: "UNISWAP_V3_QUOTER",
    poolManager: "UNISWAP_V4_POOL_MANAGER",
    stateView: "UNISWAP_V4_STATE_VIEW",
    v4Quoter: "UNISWAP_V4_QUOTER",
    multicall: "UNISWAP_MULTICALL",
    weth: "WETH_ADDRESS",
    usdg: "USDG_ADDRESS",
  } as const;
  const production = env.APP_ENV === "production";
  const wrong: string[] = [];
  if (production !== (env.CHAIN_ID === MAINNET.chainId)) wrong.push("CHAIN_ID");
  for (const key of Object.keys(names) as (keyof typeof names)[]) {
    if (production !== (uniswap[key] === MAINNET.uniswap[key])) wrong.push(names[key]);
  }
  if (wrong.length > 0) throw new EnvError(wrong);
  return {
    config: production ? MAINNET : { chainId: env.CHAIN_ID, uniswap, poolManagerBlock: 0n },
    contracts: { math: env.MATH_ADDRESS, locks: env.LOCKS_ADDRESS, reports: env.REPORTS_ADDRESS },
  };
}
