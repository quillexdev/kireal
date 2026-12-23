import { type Launch, launchSchema } from "@kireal/service-shared/launch";
import type { OpsContext } from "../context.ts";
import { Api } from "../lib/api.ts";
import { newestRunOf } from "../lib/runs.ts";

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

/** What the test network's autopilot says about this version. */
export interface Verdict {
  /** Null if it doesn't answer, or is about another version. */
  readonly launch: Launch | null;
  /** Why mainnet has to wait. Null if every check has passed for exactly this version (docs/12 section 7). */
  readonly missing: string | null;
}
export async function askForVerdict(context: OpsContext): Promise<Verdict> {
  const { env, life, log } = context;
  const wait = (missing: string, launch: Launch | null = null): Verdict => ({ launch, missing });
  let launch: Launch | null;
  try {
    launch = await readPeer(context);
  } catch (err) {
    life.signal.throwIfAborted();
    log.warn({ err }, "couldn't ask how far the test network is");
    return wait("The test network's autopilot doesn't answer");
  }
  if (!launch) return wait("The test network's autopilot hasn't written anything yet");
  if (launch.commit !== env.APP_COMMIT) return wait("The test network's checks are about another version");
  return launch.gate.passed
    ? { launch, missing: null }
    : wait("The checks on the test network haven't all passed", launch);
}

/** The checks for mainnet haven't passed, or nobody can say so now. It comes before anything is sent. */
export class GateError extends Error {}

/** docs/12 section 4: only the newest reports about real tokens count, because one difference is enough to stop. */
export async function realTokensPass({ database: { db }, env, life, log }: OpsContext): Promise<boolean> {
  try {
    return (await newestRunOf(db, "reports-live", env.APP_COMMIT))?.passed === true;
  } catch (err) {
    life.signal.throwIfAborted();
    log.warn({ err }, "couldn't read whether the reports about real tokens have passed");
    throw new GateError("The database doesn't answer");
  }
}

/** Real funds may only be used after every check has passed for exactly this version (docs/12 section 7). */
export async function requireGate(context: OpsContext): Promise<void> {
  const { missing } = await askForVerdict(context);
  if (missing !== null) throw new GateError(missing);
  if (!(await realTokensPass(context))) {
    throw new GateError("The newest reports about real tokens haven't passed for this version");
  }
}
