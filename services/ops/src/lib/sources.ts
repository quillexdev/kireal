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
  /** Whether Sourcify has the source and confirms that it gives this code. */
  readonly sourcify: boolean;
  /** The same for the network's block explorer. Null if it doesn't answer programs, as on mainnet. */
  readonly explorer: boolean | null;
}
export const isPublished = ({ sourcify, explorer }: PublishedSource) => sourcify && explorer !== false;

/** Asks both places what they show for one contract. */
async function lookUp({ chain, contracts, env, life }: OpsContext, name: Name): Promise<PublishedSource> {
  const address = contracts[CONTRACTS[name]];
  const ask = (url: string) => fetch(url, { signal: AbortSignal.any([life.signal, AbortSignal.timeout(20_000)]) });
  const entry = await ask(`${SOURCIFY}/v2/contract/${chain.chainId}/${address}`);
  if (!entry.ok && entry.status !== 404) throw new Error(`Sourcify answered ${entry.status}`);
  const { match } = z.object({ match: z.string().nullish() }).parse(await entry.json());

  const page = await ask(new URL(`/api/v2/smart-contracts/${address}`, env.EXPLORER_URL).href);
  let explorer: boolean | null = null;
  if (page.status === 404) explorer = false;
  else if (page.ok) {
    const shown = z
      .object({ is_verified: z.boolean().nullish(), source_code: z.string().nullish() })
      .parse(await page.json());
    const source = readFileSync(`${env.CONTRACTS_DIR}/src/${name}.sol`, "utf8");
    explorer = shown.is_verified === true && shown.source_code?.trim() === source.trim();
  } else if (page.status !== 403) throw new Error(`The explorer answered ${page.status}`);
  return { name, address, sourcify: typeof match === "string", explorer };
}
export function publishedSources(context: OpsContext): Promise<PublishedSource[]> {
  if (!context.env.EXPLORER_URL) throw new Error("This network has no block explorer");
  return Promise.all((Object.keys(CONTRACTS) as Name[]).map((name) => lookUp(context, name)));
}

/** Sends the source of the three contracts to Sourcify and to the block explorer, unless they already have it. */
export async function publishSources(context: OpsContext): Promise<PublishedSource[]> {
  const { chain, env, life, log } = context;
  const send = async (name: Name, address: Address, verifier: readonly string[]) => {
    const target = [address, `src/${name}.sol:${name}`, "--chain", String(chain.chainId), "--watch"];
    await forge(["verify-contract", ...target, ...verifier], { cwd: env.CONTRACTS_DIR, env: {}, log }).catch((err) =>
      // Both answer with an error if they already know the contract. What they show afterwards counts.
      log.warn({ err, name, verifier: verifier[1] }, "couldn't send a source"),
    );
  };
  for (const { name, address, sourcify, explorer } of await publishedSources(context)) {
    if (!sourcify) await send(name, address, ["--verifier", "sourcify"]);
    if (explorer === false && env.EXPLORER_API_URL) {
      await send(name, address, ["--verifier", "blockscout", "--verifier-url", env.EXPLORER_API_URL]);
    }
  }
  // They need a moment before they show it.
  await sleep(10_000, life.signal);
  return publishedSources(context);
}
