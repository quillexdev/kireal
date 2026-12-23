import { evidenceSchema, storeEvidence } from "../autopilot/gate.ts";
import type { Command } from "../context.ts";

/**
 * gate-evidence <url>: stores what was proved before the launch, for the checks of docs/12 section 7. The file is in
 * the public repository, so everybody can read what the launch page refers to.
 */
export const gateEvidence: Command = async (context, [url = ""]) => {
  if (!url.startsWith("https://")) throw new Error("Usage: gate-evidence <https://… of the JSON file>");
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`The file answered ${response.status}`);
  const evidence = evidenceSchema.parse(await response.json());
  if (evidence.commit !== context.env.APP_COMMIT) {
    throw new Error(`This is about ${evidence.commit}, and this environment runs ${context.env.APP_COMMIT}`);
  }
  await storeEvidence(context, evidence);
  return { passed: Object.values(evidence.items).every((item) => item.passed), summary: evidence };
};
