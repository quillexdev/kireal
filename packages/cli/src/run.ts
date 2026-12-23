import { readFile } from "node:fs/promises";
import { computeReport, ENGINE_EXIT, isEngineCode, KirealError, MATH_CALLS, type Value } from "@kireal/engine";
import { Api, EXIT, KIREAL_API, misused, NO_REPORT, type Output, readHash, readOptions, Stop } from "./common.ts";

const USAGE = `Usage:
  kireal report <token> --rpc <url> [--quote ETH|USDG] [--out <file>] [--api <url>]
  kireal check <report hash> --rpc <url> [--api <url>]
  kireal recompute <snapshot file | report hash> [--api <url>]
  kireal math <function> <arguments...>

report     Reads a token's pools at the newest block and computes what selling it would get, in ETH or USDG.
           --out saves the snapshot, which is the file with everything that the result is computed from.
           Uniswap v4 pools are found in the chain's events, and that can take minutes. With --api, only the
           events since the newest published report are searched, and older v4 pools come from that report.
           That's quick, but it misses the pools that the report left out.
check      Computes a published report again, reads its inputs again at the same block, and compares every
           sale with Uniswap's own quoter. The node has to keep blocks that old.
recompute  Computes a report again from its snapshot and prints its hash.
math       Runs one function of KirealMath. Without arguments, it says what the function takes.

--rpc      The address of a node on the token's chain.
--quote    What the token is sold for. ETH if it's missing.
--api      The address of Kireal's API. If it's missing, check and recompute use KIREAL_API_URL, or
           ${KIREAL_API}

Exit codes: 0 if all is the same, 1 if something isn't or if there's nothing to compute, 2 to 4 if a snapshot
is broken or no token can be sold, 64 for wrong usage, 69 if a node or the API couldn't answer.

Functions: ${MATH_CALLS.map((c) => c.name).join(", ")}
`;

/** Computes a report again from its snapshot. With a hash, the new hash has to be the same. */
async function recompute(argv: readonly string[], io: Output): Promise<number> {
  const { options, rest } = readOptions(argv, ["api"]);
  const [source] = rest;
  if (source === undefined || rest.length !== 1) throw misused("recompute needs a snapshot file or a report hash");
  const wanted = readHash(source);
  if (wanted === null) {
    const { hash } = computeReport(new Uint8Array(await readFile(source)));
    io.out(`${hash}\n`);
    return EXIT.ok;
  }
  const snapshot = await new Api(options.api).snapshot(wanted);
  if (snapshot === null) throw new Stop(NO_REPORT, EXIT.different);
  const { hash } = computeReport(snapshot);
  io.out(`${hash}\n`);
  if (hash === wanted) return EXIT.ok;
  io.err(`This isn't the report's hash. Expected ${wanted}\n`);
  return EXIT.different;
}

function readValue(type: string, text: string): Value {
  if (type === "bool") {
    if (text === "true" || text === "false") return text === "true";
  } else if (/^(-?\d+|0x[0-9a-fA-F]+)$/.test(text)) return BigInt(text);
  throw misused(`"${text}" isn't a ${type}`);
}

/** Runs one formula with the engine. KirealMath gives the same numbers on the chain. */
function math(argv: readonly string[], io: Output): number {
  const [name, ...args] = argv;
  const call = MATH_CALLS.find((c) => c.name === name);
  if (!call) throw misused(`Unknown function ${name ?? ""}`.trimEnd());
  if (args.length !== call.inputs.length) {
    throw misused(`${call.name} takes ${call.inputs.map((p) => `<${p.name}: ${p.type}>`).join(" ")}`);
  }
  const values = call.run(call.inputs.map((p, i) => readValue(p.type, args[i] ?? "")));
  for (const [i, output] of call.outputs.entries()) {
    io.out(call.outputs.length === 1 ? `${values[i]}\n` : `${output.name} ${values[i]}\n`);
  }
  return EXIT.ok;
}

/** Runs one command and returns the process's exit code. Engine errors use the codes of the file format. */
export async function run(argv: readonly string[], io: Output): Promise<number> {
  const [command, ...rest] = argv;
  try {
    if (command === "math") return math(rest, io);
    if (command === "recompute") return await recompute(rest, io);
    // The others need far more code, so it's only loaded for them.
    if (command === "report") return await (await import("./report.ts")).report(rest, io);
    if (command === "check") return await (await import("./check.ts")).check(rest, io);
    if (command === undefined || command === "help" || command === "--help") {
      io.out(USAGE);
      return command === undefined ? EXIT.usage : EXIT.ok;
    }
    throw misused(`Unknown command ${command}`);
  } catch (error) {
    if (error instanceof Stop) {
      io.err(`${error.message}\n${error.exitCode === EXIT.usage ? `\n${USAGE}` : ""}`);
      return error.exitCode;
    }
    if (error instanceof KirealError) {
      io.err(`${error.code}\n`);
      return isEngineCode(error.code) ? ENGINE_EXIT[error.code] : EXIT.different;
    }
    io.err(`${error instanceof Error ? error.message : String(error)}\n`);
    return EXIT.different;
  }
}
