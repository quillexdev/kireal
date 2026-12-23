import type { Command } from "../context.ts";
import { isPublished, publishSources } from "../lib/sources.ts";

/** Publishes the source of the three contracts, so that everybody can compare it with the code on the chain. */
export const contractsVerify: Command = async (context) => {
  const sources = await publishSources(context);
  return { passed: sources.every(isPublished), summary: { sources } };
};
