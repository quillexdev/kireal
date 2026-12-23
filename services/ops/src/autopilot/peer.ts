import { type Launch, launchSchema } from "@kireal/service-shared/launch";
import type { OpsContext } from "../context.ts";
import { Api } from "../lib/api.ts";

/**
 * How far the other environment is: staging and production tell each other through their APIs. Null if it hasn't
 * written anything yet.
 */
export async function readPeer(context: OpsContext): Promise<Launch | null> {
  const url = context.env.PEER_API_URL;
  if (!url) throw new Error("PEER_API_URL is missing");
  const response = await new Api(context, url).fetch("/v1/internal/launch");
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`The other environment's API answered ${response.status}`);
  return launchSchema.parse(await response.json());
}

/** Real funds may only be used after every check has passed for exactly this version (docs/12 section 7). */
export async function requireGate(context: OpsContext): Promise<void> {
  const peer = await readPeer(context);
  if (!peer?.gate.passed || peer.commit !== context.env.APP_COMMIT) {
    throw new Error("The checks for mainnet haven't passed for this version");
  }
}
