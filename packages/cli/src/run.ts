import { readFile } from "node:fs/promises";
import { computeReport, ENGINE_EXIT, isEngineCode, KirealError, MATH_CALLS, type Value } from "@kireal/engine";

/** Where a command writes. Tests pass their own. */
export interface Output {
  out(text: string): void;
  err(text: string): void;
}

const USAGE = `Usage:
  kireal recompute <snapshot file>
  kireal recompute <report hash> --api <url>
  kireal math <function> <arguments...>

Functions: ${MATH_CALLS.map((c) => c.name).join(", ")}
`;

/** A mistake in how a command was called. It ends with exit code 64. */
class UsageError extends Error {}

/** Splits "--name value" pairs from the other arguments. */
function readOptions(argv: readonly string[], names: readonly string[]) {
  const options = new Map<string, string>();
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i] ?? "";
    if (!word.startsWith("--")) {
      rest.push(word);
      continue;
    }
    const name = word.slice(2);
    const value = argv[++i];
    if (!names.includes(name) || value === undefined) throw new UsageError(`Unknown or incomplete option ${word}`);
    options.set(name, value);
  }
  return { options, rest };
}

async function download(url: string): Promise<Uint8Array> {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

/** Computes a report again from its snapshot. With a hash, the new hash has to be the same. */
async function recompute(argv: readonly string[], io: Output): Promise<number> {
  const { options, rest } = readOptions(argv, ["api"]);
  const [source] = rest;
  if (source === undefined || rest.length !== 1)
    throw new UsageError("recompute needs a snapshot file or a report hash");
  if (!/^0x[0-9a-fA-F]{64}$/.test(source)) {
    const { hash } = computeReport(new Uint8Array(await readFile(source)));
    io.out(`${hash}\n`);
    return 0;
  }
  const api = options.get("api") ?? process.env.KIREAL_API_URL;
  if (!api) throw new UsageError("Add --api <url> to recompute a report by its hash");
  const wanted = source.toLowerCase();
  const { hash } = computeReport(await download(`${api.replace(/\/+$/, "")}/v1/reports/${wanted}/snapshot`));
  io.out(`${hash}\n`);
  if (hash === wanted) return 0;
  io.err(`This isn't the report's hash. Expected ${wanted}\n`);
  return 1;
}

function readValue(type: string, text: string): Value {
  if (type === "bool") {
    if (text === "true" || text === "false") return text === "true";
  } else if (/^(-?\d+|0x[0-9a-fA-F]+)$/.test(text)) return BigInt(text);
  throw new UsageError(`"${text}" isn't a ${type}`);
}

/** Runs one formula with the engine. KirealMath gives the same numbers on the chain. */
function math(argv: readonly string[], io: Output): number {
  const [name, ...args] = argv;
  const call = MATH_CALLS.find((c) => c.name === name);
  if (!call) throw new UsageError(`Unknown function ${name ?? ""}`.trimEnd());
  if (args.length !== call.inputs.length) {
    throw new UsageError(`${call.name} takes ${call.inputs.map((p) => `<${p.name}: ${p.type}>`).join(" ")}`);
  }
  const values = call.run(call.inputs.map((p, i) => readValue(p.type, args[i] ?? "")));
  for (const [i, output] of call.outputs.entries()) {
    io.out(call.outputs.length === 1 ? `${values[i]}\n` : `${output.name} ${values[i]}\n`);
  }
  return 0;
}

/** Runs one command and returns the process's exit code. Engine errors use the codes of the file format. */
export async function run(argv: readonly string[], io: Output): Promise<number> {
  const [command, ...rest] = argv;
  try {
    if (command === "recompute") return await recompute(rest, io);
    if (command === "math") return math(rest, io);
    if (command === undefined || command === "help" || command === "--help") {
      io.out(USAGE);
      return command === undefined ? 64 : 0;
    }
    throw new UsageError(`Unknown command ${command}`);
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(`${error.message}\n\n${USAGE}`);
      return 64;
    }
    if (error instanceof KirealError) {
      io.err(`${error.code}\n`);
      return isEngineCode(error.code) ? ENGINE_EXIT[error.code] : 1;
    }
    io.err(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}
