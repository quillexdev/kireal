import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { ENGINE_EXIT, isEngineCode } from "@kireal/engine";
import { type Engine, EngineTimeout } from "./engine-a.ts";

/** With four of the heaviest reports at once, two cores need 10 seconds. */
const TIMEOUT_MS = 20_000;
const MEMORY_KB = 512 * 1_024;
/** A result has at most 150 short lines. */
const MAX_OUTPUT = 1 << 20;

interface Ending {
  readonly exit: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly out: Uint8Array;
  readonly err: string;
}

/** Runs the second engine once. It gets no variables, little memory and little time. */
export function runEngineB(
  path: string,
  args: readonly string[],
  input: Uint8Array,
  timeoutMs = TIMEOUT_MS,
): Promise<Ending> {
  return new Promise((resolve, reject) => {
    const limited = `ulimit -v ${MEMORY_KB} && exec "$0" "$@"`;
    const child = spawn("/bin/sh", ["-c", limited, path, ...args], { env: {}, stdio: "pipe" });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    let problem: Error | null = null;
    const end = (reason: Error) => {
      problem ??= reason;
      child.kill("SIGKILL");
    };
    const timer = setTimeout(() => end(new EngineTimeout("B", timeoutMs)), timeoutMs);
    const collect = (into: Buffer[]) => (part: Buffer) => {
      size += part.length;
      if (size > MAX_OUTPUT) end(new Error(`Engine B wrote more than ${MAX_OUTPUT} bytes`));
      else into.push(part);
    };
    child.stdout.on("data", collect(out));
    child.stderr.on("data", collect(err));
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (exit, signal) => {
      clearTimeout(timer);
      if (problem) return reject(problem);
      resolve({ exit, signal, out: new Uint8Array(Buffer.concat(out)), err: Buffer.concat(err).toString().trim() });
    });
    // An engine that has already refused the file doesn't read the rest of it.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

/** The second engine: a program written in another language, which shares no code with the first one. */
export function engineB(path: string, timeoutMs = TIMEOUT_MS): Engine {
  return async (snapshot) => {
    const { exit, signal, out, err } = await runEngineB(path, [], snapshot, timeoutMs);
    if (exit === 0) return { result: out };
    if (isEngineCode(err) && ENGINE_EXIT[err] === exit) return { code: err };
    throw new Error(`Engine B ended with ${signal ?? `code ${exit}`}: ${err.slice(0, 200)}`);
  };
}

export async function sha256Of(path: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
}
