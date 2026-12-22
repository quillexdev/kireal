// Compares the second engine with the TypeScript engine. Both have to write the same bytes, or refuse with the same code.
//   node engine/parity/compare.mjs <binary> [part/parts]
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { computeReport, ENGINE_EXIT, KirealError, MATH_CALLS } from "../../packages/engine/src/index.ts";
import { brokenSnapshot, random, randomSnapshot } from "../vectors/random.mjs";
import { parseCall, randomArguments } from "./random-calls.mjs";

const SNAPSHOTS = 10_000;
const DAMAGED = 2_000;
const CALLS = 100_000;

const [binary, share = "1/1"] = process.argv.slice(2);
const [part, parts] = share.split("/").map(Number);
if (!binary || !(part >= 1 && part <= parts)) {
  console.error("Usage: node engine/parity/compare.mjs <binary> [part/parts]");
  process.exit(64);
}
const vector = (name) => readFileSync(new URL(`../vectors/${name}`, import.meta.url), "utf8");
const seen = {};
const count = (key) => {
  seen[key] = (seen[key] ?? 0) + 1;
};
function differ(what, mine, theirs) {
  console.error(`${what} differs.\n--- TypeScript\n${mine}\n--- Second engine\n${theirs}`);
  process.exit(1);
}

/** What the second engine writes. A refusal is its code, and it needs the exit code of docs/04 and an empty output. */
function second(input, ...args) {
  const { status, stdout, stderr, error } = spawnSync(binary, args, { input, encoding: "latin1", maxBuffer: 2 ** 28 });
  if (error) throw error;
  if (status === 0 && stderr === "") return stdout;
  const code = stderr.trimEnd();
  if (stdout === "" && ENGINE_EXIT[code] === status) return code;
  return `exit code ${status}, ${stdout.length} bytes, ${stderr}`;
}
function first(work) {
  try {
    return work();
  } catch (error) {
    if (error instanceof KirealError) return error.code;
    throw error;
  }
}
const report = (text) => first(() => new TextDecoder().decode(computeReport(Buffer.from(text, "utf8")).result));

function compareSnapshot(kind, seed, text) {
  const mine = report(text);
  const theirs = second(Buffer.from(text, "utf8"));
  if (mine !== theirs) differ(`${kind} snapshot ${seed}`, `${mine}\n--- Snapshot\n${text}`, theirs);
  count(`${kind}: ${mine.startsWith("kireal-result") ? "report" : mine}`);
}
function compareCalls(kind, lines) {
  const answers = second(`${lines.join("\n")}\n`, "math").split("\n");
  if (answers.length !== lines.length + 1) throw new Error(`${lines.length} calls gave ${answers.length - 1} answers`);
  for (const [i, line] of lines.entries()) {
    const { call, values } = parseCall(line);
    const mine = first(() => call.run(values).join(" "));
    if (mine !== answers[i]) differ(line, mine, answers[i]);
    count(`${kind}: ${/^[A-Z]/.test(mine) ? "refused" : "same"}`);
  }
}

if (part === 1) {
  const hashes = JSON.parse(vector("hashes.json"));
  for (const name of Object.keys(hashes)) {
    const theirs = second(vector(`${name}.snapshot`));
    if (theirs !== vector(`${name}.result`)) differ(name, vector(`${name}.result`), theirs);
    count("canonical reports");
  }
  for (const { name, code, snapshot } of JSON.parse(vector("errors.json"))) {
    const theirs = second(Buffer.from(snapshot, "utf8"));
    if (theirs !== code) differ(name, code, theirs);
    count("canonical refusals");
  }
  const calls = JSON.parse(vector("functions.json"));
  const answers = second(`${calls.map((c) => c.run).join("\n")}\n`, "math").split("\n");
  for (const [i, { call, expect }] of calls.entries()) {
    const wanted = expect.replaceAll(/\w+:/g, "");
    if (answers[i] !== wanted) differ(call, wanted, answers[i]);
    count("canonical calls");
  }
}

for (let seed = part; seed <= SNAPSHOTS; seed += parts) {
  compareSnapshot("random", seed, randomSnapshot(seed));
  // Amounts up to 256 bits and prices at the edges, where both engines also have to stop at the same sum.
  compareSnapshot("extreme", seed, randomSnapshot(seed, { extreme: true }));
  if (seed <= DAMAGED) compareSnapshot("damaged", seed, brokenSnapshot(seed));
}

for (const [index, { name }] of MATH_CALLS.entries()) {
  const lines = [];
  for (let seed = part; seed <= CALLS; seed += parts) lines.push([name, ...randomArguments(index, seed)].join(" "));
  compareCalls(name, lines);
}
// Limbs at the edges of their range, where a long division has its rare cases.
const EDGES = [0n, 1n, 2n, (1n << 63n) - 1n, 1n << 63n, (1n << 64n) - 2n, (1n << 64n) - 1n];
const lines = [];
for (let seed = part; seed <= CALLS; seed += parts) {
  const r = random(400_000_000 + seed);
  const edges = () => {
    let value = 0n;
    for (let n = r.int(1, 4); n > 0; n--) value = (value << 64n) | (r.chance(0.8) ? r.pick(EDGES) : r.bits(64));
    return value;
  };
  lines.push(`${r.pick(["mulDiv", "mulDivUp"])} ${edges()} ${edges()} ${edges()}`);
}
compareCalls("edges of the division", lines);

console.log(`part ${part} of ${parts}, no difference: ${JSON.stringify(seen, null, 1)}`);
