import { readFileSync } from "node:fs";
import type { Address } from "@kireal/engine";
import { sleep } from "@kireal/service-shared/shutdown";
import { z } from "zod";
import type { OpsContext } from "../context.ts";
import { forge } from "./forge.ts";

const SOURCIFY = "https://sourcify.dev/server";
const CONTRACTS = { KirealMath: "math", KirealLocks: "locks", KirealReports: "reports" } as const;
type Name = keyof typeof CONTRACTS;

export interface PublishedSource {
  readonly name: Name;
  readonly address: Address;
  /** Whether Sourcify has exactly our source. The code holds a hash of it, so only that one is an exact match. */
  readonly sourcify: boolean;
  /** The same for the network's block explorer. Null if it doesn't answer programs, as on mainnet. */
  readonly explorer: boolean | null;
}
/** An explorer that can't be asked stops nobody: everybody can read the source at Sourcify and compare it. */
export const isPublished = ({ sourcify, explorer }: PublishedSource) => sourcify && explorer !== false;

export interface SourceOptions {
  /** The address of Sourcify's API. */
  readonly sourcify?: string;
  /** How long both places get before they're asked what they show. */
  readonly pauseMs?: number;
}

/** Asks both places what they show for one contract. */
async function lookUp(context: OpsContext, name: Name, sourcify: string): Promise<PublishedSource> {
  const { chain, contracts, env, life } = context;
  const address = contracts[CONTRACTS[name]];
  const ask = (url: string) => fetch(url, { signal: AbortSignal.any([life.signal, AbortSignal.timeout(20_000)]) });
  const entry = await ask(`${sourcify}/v2/contract/${chain.chainId}/${address}`);
  if (!entry.ok && entry.status !== 404) throw new Error(`Sourcify answered ${entry.status}`);
  const { match } = z.object({ match: z.string().nullish() }).parse(await entry.json());

  const page = await ask(new URL(`/api/v2/smart-contracts/${address}`, env.EXPLORER_URL).href);
  let explorer: boolean | null = null;
  if (page.status === 404) explorer = false;
  else if (page.ok) {
    const shown = z
      .object({ is_fully_verified: z.boolean().nullish(), source_code: z.string().nullish() })
      .parse(await page.json());
    const source = readFileSync(`${env.CONTRACTS_DIR}/src/${name}.sol`, "utf8");
    explorer = shown.is_fully_verified === true && shown.source_code?.trim() === source.trim();
  } else if (page.status !== 403) throw new Error(`The explorer answered ${page.status}`);
  return { name, address, sourcify: match === "exact_match", explorer };
}
function publishedSources(context: OpsContext, sourcify: string): Promise<PublishedSource[]> {
  if (!context.env.EXPLORER_URL) throw new Error("This network has no block explorer");
  return Promise.all((Object.keys(CONTRACTS) as Name[]).map((name) => lookUp(context, name, sourcify)));
}

/**
 * Foundry would ask an explorer itself whether it knows the contract. It would then stop at any source, even at a copy
 * that somebody else has changed, and also at a refusal. What is missing was already looked up here.
 */
const SEND = ["--skip-is-verified-check"];
const AND_WAIT = [...SEND, "--watch"];
/** For an explorer that refuses programs. Foundry repeats a request that fails at least once. */
const ONLY_SEND = [...SEND, "--retries", "1"];

/**
 * Sends the source of the three contracts to Sourcify and to the block explorer, unless they already have it. An
 * explorer that refuses to say so gets it too. Nobody can know whether it takes it.
 */
export async function publishSources(
  context: OpsContext,
  { sourcify = SOURCIFY, pauseMs = 10_000 }: SourceOptions = {},
): Promise<PublishedSource[]> {
  const { chain, env, life, log } = context;
  const send = async ({ name, address }: PublishedSource, verifier: string, url: string, how: readonly string[]) => {
    const target = [address, `src/${name}.sol:${name}`, "--chain", String(chain.chainId)];
    const args = ["verify-contract", ...target, "--verifier", verifier, "--verifier-url", url, ...how];
    await forge(args, { cwd: env.CONTRACTS_DIR, env: {}, log }).catch((err) =>
      // Both answer with an error if they already know the contract. What they show afterwards counts.
      log.warn({ err, name, verifier }, "couldn't send a source"),
    );
  };
  for (const source of await publishedSources(context, sourcify)) {
    if (!source.sourcify) await send(source, "sourcify", sourcify, AND_WAIT);
    if (source.explorer !== true && env.EXPLORER_API_URL) {
      await send(source, "blockscout", env.EXPLORER_API_URL, source.explorer === null ? ONLY_SEND : AND_WAIT);
    }
  }
  // They need a moment before they show it.
  await sleep(pauseMs, life.signal);
  return publishedSources(context, sourcify);
}
