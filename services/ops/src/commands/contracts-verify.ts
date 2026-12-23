import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { Command, CommandResult, OpsContext } from "../context.ts";
import { forge } from "../lib/forge.ts";
import { isPublished, publishSources } from "../lib/sources.ts";

const CONTRACTS = { KirealMath: "math", KirealLocks: "locks", KirealReports: "reports" } as const;

/**
 * contracts-verify: publishes the source of the three contracts, so that everybody can compare it with the code on the
 * chain. With --standard-json, it publishes nothing. It writes the files for the explorer's own form to the volume, in
 * case that the explorer doesn't take them from a program.
 */
export const contractsVerify: Command = async (context, args) => {
  if (args.join() === "--standard-json") return writeInputs(context);
  if (args.length > 0) throw new Error("Usage: contracts-verify [--standard-json]");
  const sources = await publishSources(context);
  return { passed: sources.every(isPublished), summary: { sources } };
};

const artifactSchema = z.object({ metadata: z.object({ compiler: z.object({ version: z.string() }) }) });

/** Everything that the form asks for. None of the three contracts has arguments. */
async function writeInputs({ contracts, env, log }: OpsContext): Promise<CommandResult> {
  const folder = join(env.DATA_DIR, "sources");
  await mkdir(folder, { recursive: true });
  const forms = [];
  for (const [name, key] of Object.entries(CONTRACTS)) {
    const contract = `src/${name}.sol:${name}`;
    const target = [contracts[key], contract];
    const options = { cwd: env.CONTRACTS_DIR, env: {}, log };
    const output = await forge(["verify-contract", ...target, "--show-standard-json-input"], options);
    // It's one long line. Warnings can stand around it.
    const input = output.split("\n").find((line) => line.startsWith("{") && line.includes('"language":"Solidity"'));
    if (!input) throw new Error(`Foundry has no source of ${name} for the form. It says: ${output.slice(0, 300)}`);
    const file = join(folder, `${name}.json`);
    await writeFile(file, input);
    const artifact = readFileSync(join(env.CONTRACTS_DIR, `out/${name}.sol/${name}.json`), "utf8");
    const { version } = artifactSchema.parse(JSON.parse(artifact)).metadata.compiler;
    forms.push({ address: contracts[key], contract, compiler: `v${version}`, license: "MIT", file });
  }
  log.info({ next: `node scripts/ops.mjs ${env.APP_ENV} --get sources <folder>` }, "the files are ready to be fetched");
  return { passed: true, summary: { forms } };
}
