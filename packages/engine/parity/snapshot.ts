// Compares everybody who can compute a report on one snapshot: engine A, engine B, Uniswap's SDK and the contract
// KirealMath. It sells into each pool alone, for each size, and names the first difference (docs/14 section 2,
// ENGINES_DISAGREE). It needs Foundry, so it runs on the workbench. This gets failure 12 of production and compares it:
//   node scripts/ops.mjs production failure-snapshot 12
//   node scripts/ops.mjs production --get snapshots .run/snapshots
//   node scripts/wb.mjs --dirty=.run/snapshots/12.snapshot "node packages/engine/parity/snapshot.ts .run/snapshots/12.snapshot"
// Another program than the released engine B can be named after the file. The exit code is 0 if nothing differs, 1 if
// there is a difference, and 70 if the comparison itself failed.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import {
  BPS,
  computeReport,
  isEngineCode,
  keccak256,
  MAX_SQRT_PRICE,
  MAX_TICK,
  MAX_U128,
  MIN_SQRT_PRICE,
  MIN_TICK,
  mulDiv,
  nextBoundary,
  type PoolState,
  parseResult,
  parseSnapshot,
  SIZES,
  sell,
  sellableSupply,
  writeSnapshot,
} from "../src/index.ts";
import {
  formulaA,
  type Judge,
  kirealMath,
  outcome,
  readFormula,
  type Sdk,
  type SecondEngine,
  secondEngine,
  uniswapSdk,
} from "./judges.ts";
import { releasedEngine } from "./released.ts";
import type { End } from "./sdk.ts";

export interface Judges {
  readonly engineB: SecondEngine;
  readonly sdk: Sdk;
  readonly math: Judge;
}
interface Answer {
  readonly name: string;
  readonly text: string;
  /** It isn't what engine A says. */
  readonly differs: boolean;
}
export interface Difference {
  /** The pool, the size and the step, as far as they are known. */
  readonly where: string;
  readonly what: string;
  readonly answers: readonly Answer[];
}

const ENGINE_A = "engine A";

/** A formula that a sale needs, such as "tickAtSqrtPrice 4295128739", and what engine A says. */
interface Question {
  readonly step: number;
  readonly line: string;
  readonly mine: string;
}
/** Goes the way of a sale step by step, and gives every formula on it. A refusal ends the way. */
export function questionsOf(pool: PoolState, amount: bigint): { questions: Question[]; end: Omit<End, "out"> } {
  const { zeroForOne, ticks, spacing, fee } = pool;
  const limit = zeroForOne ? MIN_SQRT_PRICE + 1n : MAX_SQRT_PRICE - 1n;
  const questions: Question[] = [];
  let { sqrtPrice, tick, liquidity } = pool;
  let left = amount;
  for (let step = 1; left > 0n && sqrtPrice !== limit; step++) {
    const ask = (line: string): readonly bigint[] => {
      const mine = formulaA(line);
      questions.push({ step, line, mine });
      return isEngineCode(mine) ? [] : mine.split(" ").map(BigInt);
    };
    const boundary = nextBoundary(ticks, tick, spacing, zeroForOne);
    const near = Math.max(MIN_TICK, Math.min(MAX_TICK, boundary.tick));
    const [edge = 0n] = ask(`sqrtPriceAtTick ${near}`);
    const target = zeroForOne ? (edge > limit ? edge : limit) : edge < limit ? edge : limit;
    const [next, amountIn = 0n, , paid = 0n] = ask(`swapStep ${sqrtPrice} ${target} ${liquidity} ${left} ${fee}`);
    if (next === undefined) break;
    const hasMoved = next !== sqrtPrice;
    sqrtPrice = next;
    left -= amountIn + paid;
    if (sqrtPrice === edge) {
      if (boundary.initialized) liquidity += zeroForOne ? -boundary.net : boundary.net;
      if (liquidity < 0n || liquidity > MAX_U128) break;
      tick = zeroForOne ? near - 1 : near;
    } else if (hasMoved) {
      const [at = 0n] = ask(`tickAtSqrtPrice ${sqrtPrice}`);
      tick = Number(at);
    }
  }
  return { questions, end: { sqrtPrice, tick, liquidity } };
}

/** An answer with the names of its numbers. */
function named(line: string, answer: string): string {
  if (!/^-?\d/.test(answer)) return answer;
  const values = answer.split(" ");
  const outputs = readFormula(line).call.outputs.map(({ name }) => name);
  // The SDK's step has the fee in another place, so only the sum of both can be compared.
  const names = values.length === outputs.length ? outputs : ["next", "amountIn + fee", "amountOut"];
  return values.map((value, i) => `${names[i]} ${value}`).join(", ");
}
/** So many formulas at once. Engine B takes 32 MiB, and KirealMath gets them in a few requests. */
const AT_ONCE = 20_000;
/** The answers of everybody to all these formulas. */
async function askAll(lines: readonly string[], judges: readonly Judge[]) {
  return await Promise.all(
    judges.map(async (judge) => {
      const answers = new Map<string, string>();
      for (let i = 0; i < lines.length; i += AT_ONCE) {
        const some = lines.slice(i, i + AT_ONCE);
        const said = await judge.formulas(some);
        for (const [k, line] of some.entries()) answers.set(line, said[k] ?? "no answer");
      }
      return { judge, answers };
    }),
  );
}
/** The first formula to which somebody gives another answer than engine A. */
function firstFormula(questions: readonly Question[], said: Awaited<ReturnType<typeof askAll>>) {
  for (const { step, line, mine } of questions) {
    const others = said.map(({ judge, answers }): Answer => {
      const text = answers.get(line) ?? "no answer";
      const expected = judge.expected(line, mine);
      return { name: judge.name, text, differs: expected !== null && expected !== text };
    });
    if (!others.some(({ differs }) => differs)) continue;
    const { call, values } = readFormula(line);
    const what = `${call.name}: ${call.inputs.map(({ name }, i) => `${name} ${values[i]}`).join(", ")}`;
    const answers = [{ name: ENGINE_A, text: mine, differs: false }, ...others];
    return { step, what, answers: answers.map((answer) => ({ ...answer, text: named(line, answer.text) })) };
  }
  return null;
}

const both = (mine: string, { name }: Judge, theirs: string): Answer[] => [
  { name: ENGINE_A, text: mine, differs: false },
  { name, text: theirs, differs: true },
];
const reportOf = (bytes: Uint8Array) => outcome(() => new TextDecoder().decode(computeReport(bytes).result));
/** The first line that two reports don't share. Null if they are the same. */
function firstLine(mine: string, theirs: string): readonly [string, string] | null {
  if (mine === theirs) return null;
  const [a, b] = [mine.split("\n"), theirs.split("\n")];
  const at = a.findIndex((line, i) => line !== b[i]);
  const i = at < 0 ? a.length : at;
  return [a[i] ?? "nothing more", b[i] ?? "nothing more"];
}
const textOfEnd = ({ out, sqrtPrice, tick, liquidity }: End) =>
  `pays ${out}, price ${sqrtPrice}, tick ${tick}, liquidity ${liquidity}`;

interface Sale {
  readonly bps: number;
  readonly amount: bigint;
  /** The report gives the pool only this part of the sale. */
  readonly isPart: boolean;
}
/** The whole of each size, and then the parts that engine A's report gives to the pool. */
function salesInto(index: number, sellable: bigint, report: string): Sale[] {
  const whole = SIZES.map((bps) => ({ bps, amount: mulDiv(sellable, BigInt(bps), BPS), isPart: false }));
  if (isEngineCode(report)) return whole;
  const parts = parseResult(new TextEncoder().encode(report)).sizes.flatMap(({ bps, amount, legs }) =>
    legs
      .filter(({ pool, sold }) => pool === index && sold !== amount)
      .map(({ sold }) => ({ bps, amount: sold, isPart: true })),
  );
  return [...whole, ...parts];
}

/**
 * The first difference in the sales into one pool, with the smallest size first. `alone` is the first line that differs
 * in a report about this pool alone.
 */
async function comparePool(
  pool: PoolState,
  sales: readonly Sale[],
  { engineB, sdk, math }: Judges,
  alone: ReturnType<typeof firstLine>,
): Promise<Difference | null> {
  const ways = sales.map((sale) => ({ ...sale, questions: questionsOf(pool, sale.amount).questions }));
  const lines = new Set(ways.flatMap(({ questions }) => questions.map(({ line }) => line)));
  const said = await askAll([...lines], [engineB, sdk, math]);
  for (const { bps, amount, isPart, questions } of ways) {
    const where = `${isPart ? "its part of " : ""}the sale of ${bps / 100}%, ${amount} units`;
    const formula = firstFormula(questions, said);
    if (formula) return { ...formula, where: `${where}, step ${formula.step}` };
    // Everybody computes the same steps. What is left is how a sale puts them together.
    const mine = outcome(() => {
      const { out, state } = sell(pool, amount);
      return textOfEnd({ ...state, out });
    });
    if (!isEngineCode(mine)) {
      const theirs = await sdk.sale(pool, amount).then(textOfEnd, (error: Error) => `refused: ${error.message}`);
      if (theirs !== mine) return { where, what: "how the sale ends", answers: both(mine, sdk, theirs) };
    }
    if (alone && !isPart && alone[0].startsWith(`s,${bps},`)) {
      return { where, what: "a report about this pool alone", answers: both(alone[0], engineB, alone[1]) };
    }
  }
  return alone && { where: "its report", what: "a pool alone", answers: both(alone[0], engineB, alone[1]) };
}

export async function compareSnapshot(
  bytes: Uint8Array,
  judges: Judges,
  say: (text: string) => void,
): Promise<Difference | null> {
  const { engineB } = judges;
  const mine = reportOf(bytes);
  const line = firstLine(mine, engineB.report(bytes));
  const result = isEngineCode(mine) ? mine : keccak256(new TextEncoder().encode(mine));
  say(`The whole report: ${line ? "the engines give DIFFERENT ones" : `both engines give ${result}`}`);
  const rest = (what: string): Difference | null =>
    line && { where: "the whole report", what, answers: both(line[0], engineB, line[1]) };

  const reading = outcome(() => `block ${parseSnapshot(bytes).block}`);
  if (isEngineCode(reading)) return rest(`engine A can't read the file: ${reading}`);
  const snapshot = parseSnapshot(bytes);
  const { pools, hooked } = snapshot;
  if (hooked.length > 0) {
    say(`Only Uniswap's quoter can price a pool with such a hook: ${hooked.map(({ id }) => id).join(", ")}`);
  }
  let first: Difference | null = null;
  for (const [index, pool] of pools.entries()) {
    const only = writeSnapshot({ ...snapshot, pools: [pool], hooked: [] });
    const alone = firstLine(reportOf(only), engineB.report(only));
    const sales = salesInto(index, sellableSupply(snapshot), mine);
    const found = await comparePool(pool, sales, judges, alone);
    const name = `Pool ${index}, ${pool.kind} ${pool.id}`;
    say(`${name}: ${found ? "DIFFERENT" : `${sales.length} sales, all the same`}`);
    if (found) first ??= { ...found, where: `${name}: ${found.where}` };
  }
  return first ?? rest("each pool alone is the same, so it's how the sale is split, or something around it");
}

export function textOf({ where, what, answers }: Difference): string {
  const width = Math.max(...answers.map(({ name }) => name.length));
  const lines = answers.map(({ name, text, differs }) => `${differs ? "*" : " "} ${name.padEnd(width)}  ${text}`);
  return [`The first difference: ${where}`, what, ...lines, "* isn't what engine A says"].join("\n");
}

async function main([file, program]: readonly string[]): Promise<number> {
  if (!file) {
    console.error("Usage: node packages/engine/parity/snapshot.ts <snapshot file> [program of engine B]");
    return 64;
  }
  const bytes = readFileSync(file);
  const math = await kirealMath();
  try {
    const judges = { engineB: secondEngine(program ?? releasedEngine()), sdk: uniswapSdk, math };
    const difference = await compareSnapshot(bytes, judges, console.log);
    console.log(difference ? textOf(difference) : "Nothing differs.");
    return difference ? 1 : 0;
  } finally {
    math.stop();
  }
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await main(process.argv.slice(2)).catch((error) => {
    console.error(error);
    return 70;
  });
}
