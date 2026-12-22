import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type Hex, KirealError, keccak256, MATH_CALLS } from "@kireal/engine";
import type { Engine } from "./engine-a.ts";
import { runEngineB, sha256Of } from "./engine-b.ts";

export interface EnginePaths {
  /** The second engine. */
  readonly program: string;
  /** engine/vectors. */
  readonly vectors: string;
}

/** The program on this server isn't the one that was tested and released. */
export class EngineHashError extends Error {
  constructor(actual: string) {
    super(`The second engine has the hash ${actual}`);
    this.name = "EngineHashError";
  }
}

/** Runs one formula from a line such as "mulDiv 7 3 2", and answers as the second engine does. */
function runCall(line: string): string {
  const [name, ...words] = line.split(" ");
  const call = MATH_CALLS.find((c) => c.name === name);
  if (!call) throw new Error(`${name} isn't a formula`);
  try {
    return call
      .run(words.map((word) => (word === "true" || word === "false" ? word === "true" : BigInt(word))))
      .join(" ");
  } catch (error) {
    if (error instanceof KirealError) return error.code;
    throw error;
  }
}

/**
 * Before the first report, both engines have to give the expected answer to every vector in docs/04 section 11. It
 * throws if one of them doesn't, and otherwise says how many there were.
 */
export async function testEngines(
  engines: { readonly a: Engine; readonly b: Engine },
  { program, vectors }: EnginePaths,
  sha256: string,
): Promise<{ reports: number; refusals: number; calls: number }> {
  const actual = await sha256Of(program);
  if (actual !== sha256) throw new EngineHashError(actual);
  const read = async <T>(name: string): Promise<T> => JSON.parse(await readFile(join(vectors, name), "utf8"));
  const [hashes, refusals, calls] = await Promise.all([
    read<Record<string, Hex>>("hashes.json"),
    read<{ name: string; code: string; snapshot: string }[]>("errors.json"),
    read<{ run: string; expect: string }[]>("functions.json"),
  ]);
  const wrong: string[] = [];
  const compare = (what: string, got: string, expected: string) => {
    if (got !== expected) wrong.push(`${what}: ${got} instead of ${expected}`);
  };

  for (const [name, engine] of Object.entries(engines)) {
    const answerTo = async (snapshot: Uint8Array) => {
      const answer = await engine(snapshot);
      return "result" in answer ? keccak256(answer.result) : answer.code;
    };
    for (const [id, hash] of Object.entries(hashes)) {
      compare(`${id} in engine ${name}`, await answerTo(await readFile(join(vectors, `${id}.snapshot`))), hash);
    }
    for (const { name: file, code, snapshot } of refusals) {
      compare(`"${file}" in engine ${name}`, await answerTo(new TextEncoder().encode(snapshot)), code);
    }
  }
  const lines = calls.map(({ run }) => run);
  const { out } = await runEngineB(program, ["math"], new TextEncoder().encode(`${lines.join("\n")}\n`));
  const answers = new TextDecoder().decode(out).split("\n");
  for (const [i, { run, expect }] of calls.entries()) {
    // The specification labels some answers, such as "next:".
    const expected = expect.replaceAll(/\w+:/g, "");
    compare(`${run} in engine a`, runCall(run), expected);
    compare(`${run} in engine b`, answers[i] ?? "nothing", expected);
  }
  if (wrong.length > 0) throw new Error(`The engines failed their own test. ${wrong.slice(0, 5).join("; ")}`);
  return { reports: Object.keys(hashes).length, refusals: refusals.length, calls: calls.length };
}
