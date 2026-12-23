// The variables of every service (docs/11 section 7), except secrets. `railway.mjs variables` applies them.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => JSON.parse(readFileSync(join(ROOT, path), "utf8"));

/** The folder that the owner works in. A clean copy that git made for a deployment still belongs to its repository. */
function mainFolder() {
  const question = ["-C", ROOT, "rev-parse", "--path-format=absolute", "--git-common-dir"];
  const { status, stdout } = spawnSync("git", question, { encoding: "utf8" });
  // The copies on the workbench have no repository, and no file of the owner either.
  return status === 0 ? dirname(stdout.trim()) : ROOT;
}
/** What the owner may add (docs/00). Git ignores the file, and an empty value means that there is none. */
const OWNER_FILE = join(mainFolder(), "owner.env");
const owner = existsSync(OWNER_FILE) ? parseEnv(readFileSync(OWNER_FILE, "utf8")) : {};

/** Measured in S1 (reports/run-1/S1.md): the first list is the main source, the second one confirms it. */
const NETWORKS = {
  mainnet: {
    CHAIN_ID: "4663",
    RPC_URLS_A: "https://rpc.mainnet.chain.robinhood.com,https://robinhood.drpc.org",
    RPC_URLS_B:
      "https://robinhood-rpc.publicnode.com,https://robinhood.daybreak-rpc.network,https://robinhood.api.pocket.network",
    EXPLORER_URL: "https://robinhoodchain.blockscout.com",
    EXPLORER_API_URL: "https://robinhoodchain.blockscout.com/api/",
    UNISWAP_V2_FACTORY: "0x8bceaa40b9acdfaedf85adf4ff01f5ad6517937f",
    UNISWAP_V3_FACTORY: "0x1f7d7550b1b028f7571e69a784071f0205fd2efa",
    UNISWAP_V3_QUOTER: "0x33e885ed0ec9bf04ecfb19341582aadcb4c8a9e7",
    UNISWAP_V4_POOL_MANAGER: "0x8366a39cc670b4001a1121b8f6a443a643e40951",
    UNISWAP_V4_STATE_VIEW: "0xf3334192d15450cdd385c8b70e03f9a6bd9e673b",
    UNISWAP_V4_QUOTER: "0x8dc178efb8111bb0973dd9d722ebeff267c98f94",
    UNISWAP_MULTICALL: "0x282a3c4d320cc7f0d5eaf56b8029e4b88338f0a3",
    WETH_ADDRESS: "0x0bd7d308f8e1639fab988df18a8011f41eacad73",
    USDG_ADDRESS: "0x5fc5360d0400a0fd4f2af552add042d716f1d168",
  },
  testnet: {
    CHAIN_ID: "46630",
    RPC_URLS_A: "https://rpc.testnet.chain.robinhood.com,https://robinhood-testnet.drpc.org",
    RPC_URLS_B: "https://robinhood-sepolia-rpc.publicnode.com",
    EXPLORER_URL: "https://explorer.testnet.chain.robinhood.com",
    EXPLORER_API_URL: "https://explorer.testnet.chain.robinhood.com/api/",
  },
  // The private chain. Each path is a separate channel of the fault proxy.
  rehearsal: {
    CHAIN_ID: "46630",
    RPC_URLS_A: "http://chain.railway.internal:8546/a,http://chain.railway.internal:8546/spare",
    RPC_URLS_B: "http://chain.railway.internal:8546/b",
  },
};
const TESTNET_WETH = "0x7943e237c7f95da44e0301572d358911207852fa";

const PLACES = {
  production: { network: "mainnet", api: "https://kireal-api.up.railway.app", web: "https://kireal-app.vercel.app" },
  staging: {
    network: "testnet",
    api: "https://kireal-api-staging.up.railway.app",
    web: "https://kireal-staging.vercel.app",
  },
  rehearsal: {
    network: "rehearsal",
    api: "https://kireal-api-rehearsal.up.railway.app",
    web: "https://kireal-rehearsal.vercel.app",
    rpc: "https://kireal-chain-rehearsal.up.railway.app",
  },
};
/** Where the parts of an environment are. The owner's domain, if there is one, is the address of production's website. */
export function placeOf(env) {
  const place = PLACES[env];
  if (!place) throw new Error(`There is no ${env} environment`);
  return env === "production" && owner.CUSTOM_DOMAIN ? { ...place, web: addressOf(owner.CUSTOM_DOMAIN) } : place;
}
/** A domain can be written with https:// or without it. */
function addressOf(domain) {
  const [, name] =
    /^(?:https:\/\/)?((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9])\/?$/i.exec(domain) ?? [];
  if (!name) throw new Error("CUSTOM_DOMAIN in owner.env has to be a domain, such as kireal.example");
  return `https://${name.toLowerCase()}`;
}
/** What a person should know before the variables of an environment are set. */
export function remarksOn(env) {
  const { web } = placeOf(env);
  const reason = owner.CUSTOM_DOMAIN ? "as CUSTOM_DOMAIN in owner.env says" : "because owner.env has no CUSTOM_DOMAIN";
  return [
    ...(existsSync(OWNER_FILE)
      ? []
      : [`There's no ${OWNER_FILE}, so no nodes, alarms or domain of the owner are used.`]),
    ...(env === "production" ? [`The website's address is ${web}, ${reason}.`] : []),
  ];
}

function chainVariables(env) {
  const known = read("deployments/environments.json")[env];
  const { uniswap } = known;
  // Uniswap isn't on the testnet, so both test networks use copies whose addresses follow from the TestInfra wallet.
  const test = uniswap && {
    UNISWAP_V3_FACTORY: uniswap.v3Factory,
    UNISWAP_V3_QUOTER: uniswap.v3Quoter,
    UNISWAP_V4_POOL_MANAGER: uniswap.poolManager,
    UNISWAP_V4_STATE_VIEW: uniswap.stateView,
    UNISWAP_V4_QUOTER: uniswap.v4Quoter,
    UNISWAP_MULTICALL: uniswap.multicall,
    WETH_ADDRESS: env === "staging" ? TESTNET_WETH : uniswap.weth,
    USDG_ADDRESS: uniswap.usdg,
  };
  const network = NETWORKS[PLACES[env].network];
  // The owner's nodes are for mainnet and come first. Their addresses may contain a key, so the website never gets them.
  const nodes = env === "production" && {
    RPC_URLS_A: [owner.RPC_URL_PRIMARY, network.RPC_URLS_A].filter(Boolean).join(),
    RPC_URLS_B: [owner.RPC_URL_SECONDARY, network.RPC_URLS_B].filter(Boolean).join(),
  };
  return {
    ...network,
    ...nodes,
    ...test,
    MATH_ADDRESS: known.math,
    LOCKS_ADDRESS: known.locks,
    REPORTS_ADDRESS: known.reports,
  };
}

/** Variables by service. A null value means a secret that `railway.mjs` creates once and keeps. */
export function variablesOf(env, service, commit) {
  const { api, web } = placeOf(env);
  const base = { APP_ENV: env, APP_COMMIT: commit, PORT: "8080" };
  // Railway fills in the reference, so the password never passes through this computer.
  const backend = { ...base, DATABASE_URL: `\${{Postgres.DATABASE_URL}}`, ...chainVariables(env) };
  const alerts = env !== "rehearsal" && owner.ALERT_WEBHOOK_URL && { ALERT_WEBHOOK_URL: owner.ALERT_WEBHOOK_URL };
  switch (service) {
    case "indexer":
    case "reporter":
      return { ...backend, ...alerts };
    case "api":
      return {
        ...backend,
        PUBLIC_API_URL: api,
        WEB_ORIGIN: web,
        REPORTS_PER_DAY_MAX: env === "rehearsal" ? "100000" : "20000",
        INTERNAL_HMAC_SECRET: null,
      };
    case "ops":
      return {
        ...backend,
        ...alerts,
        PUBLIC_API_URL: api,
        WEB_URL: web,
        // In the rehearsal, the suite "all" starts the autopilot itself, on a chain that it has just emptied.
        OPS_COMMAND: env === "rehearsal" ? "idle" : "autopilot",
        // Staging and production tell each other how far the launch is. The rehearsal has both halves and asks itself.
        PEER_API_URL: PLACES[{ staging: "production", production: "staging" }[env] ?? env].api,
        INTERNAL_HMAC_SECRET: null,
        PREVIEW_SECRET: null,
        ...(env === "rehearsal" ? { ANVIL_URL: "http://chain.railway.internal:8545" } : {}),
      };
    case "chain":
      return { PORT: "8080", CHAIN_ID: NETWORKS.rehearsal.CHAIN_ID };
    default:
      throw new Error(`${service} has no variables here`);
  }
}
/** The variables of the website (docs/11 section 7). Browsers get all of them, so there is no secret among them. */
export function siteVariablesOf(env) {
  const { network, api, web, rpc } = placeOf(env);
  const { CHAIN_ID, RPC_URLS_A, EXPLORER_URL } = NETWORKS[network];
  const { math, locks, reports } = read("deployments/environments.json")[env];
  return {
    NEXT_PUBLIC_APP_ENV: env,
    NEXT_PUBLIC_CHAIN_ID: CHAIN_ID,
    NEXT_PUBLIC_SITE_URL: web,
    NEXT_PUBLIC_API_URL: api,
    NEXT_PUBLIC_RPC_URL: rpc ?? RPC_URLS_A.split(",")[0],
    ...(EXPLORER_URL ? { NEXT_PUBLIC_EXPLORER_URL: EXPLORER_URL } : {}),
    NEXT_PUBLIC_REPO_URL: "https://github.com/quillexdev/kireal",
    NEXT_PUBLIC_MATH_ADDRESS: math,
    NEXT_PUBLIC_LOCKS_ADDRESS: locks,
    NEXT_PUBLIC_REPORTS_ADDRESS: reports,
    // Vercel then uses the version of pnpm that package.json names.
    ENABLE_EXPERIMENTAL_COREPACK: "1",
  };
}
/** Staging and production talk to each other, so they sign with the same secret. */
export const sharedWith = (env, name) =>
  name === "INTERNAL_HMAC_SECRET" && env !== "rehearsal" ? ["staging", "production"] : [env];
