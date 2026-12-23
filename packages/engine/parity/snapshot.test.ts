import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomSnapshot } from "../../../engine/vectors/random.mjs";
import { computeReport, isEngineCode, parseSnapshot, SIZES, sell, sellableSupply } from "../src/index.ts";
import { formulaA, type Judge, kirealMath, outcome, type SecondEngine, secondEngine, uniswapSdk } from "./judges.ts";
import { releasedEngine } from "./released.ts";
import { compareSnapshot, type Judges, questionsOf, textOf } from "./snapshot.ts";

const encode = (text: string) => new TextEncoder().encode(text);
const FILE = fileURLToPath(new URL("../../../engine/vectors/S2.snapshot", import.meta.url));
/** The random snapshots that engine A can read, up to so many of both kinds. */
const readable = (count: number) =>
  Array.from({ length: count }, (_, i) => [randomSnapshot(i + 1), randomSnapshot(i + 1, { extreme: true })])
    .flat()
    .map(encode)
    .filter((bytes) => !isEngineCode(outcome(() => String(parseSnapshot(bytes).block))));

/** Engine A in the place of engine B and of KirealMath. A test gives one of them a mistake. */
const twin: SecondEngine = {
  name: "engine B",
  report: (bytes) => outcome(() => new TextDecoder().decode(computeReport(bytes).result)),
  formulas: async (lines) => lines.map(formulaA),
  expected: (_, mine) => mine,
};
const equals: Judges = { engineB: twin, sdk: uniswapSdk, math: { ...twin, name: "KirealMath" } };
/** The formulas with one more unit in what the seventh step pays that isn't empty. */
const wrongStep = (judge: Judge) => {
  let count = 0;
  let wrong = "";
  return async (lines: readonly string[]) => {
    const answers = await judge.formulas(lines);
    return answers.map((answer, i) => {
      const line = lines[i] ?? "";
      const values = answer.split(" ");
      const at = values.length === 4 ? 2 : 1;
      if (!line.startsWith("swapStep") || values[at] === "0" || isEngineCode(answer)) return answer;
      if (++count === 7) wrong = line;
      return line === wrong ? values.with(at, `${BigInt(values[at] ?? 0) + 1n}`).join(" ") : answer;
    });
  };
};
/** Compares with some of the judges changed. Gives the text of the difference, and every line before it. */
async function compare(bytes: Uint8Array, changes: Partial<Judges> = {}) {
  const lines: string[] = [];
  const difference = await compareSnapshot(bytes, { ...equals, ...changes }, (text) => lines.push(text));
  return { lines, difference, text: difference ? textOf(difference) : "" };
}

describe("the formulas of a sale", () => {
  it("are those that the engine's own sale needs", () => {
    let count = 0;
    for (const bytes of readable(80)) {
      const snapshot = parseSnapshot(bytes);
      for (const pool of snapshot.pools) {
        for (const bps of SIZES) {
          const amount = (sellableSupply(snapshot) * BigInt(bps)) / 10_000n;
          const { sqrtPrice, tick, liquidity } = questionsOf(pool, amount).end;
          const mine = outcome(() => {
            const { state } = sell(pool, amount);
            return `${state.sqrtPrice} ${state.tick} ${state.liquidity}`;
          });
          if (isEngineCode(mine)) continue;
          expect(`${sqrtPrice} ${tick} ${liquidity}`).toBe(mine);
          count++;
        }
      }
    }
    expect(count).toBeGreaterThan(2_000);
  });
});

describe("the comparison of a snapshot", () => {
  const snapshot = encode(randomSnapshot(4));

  it("names the pool, the size, the step and the formula that one of them computes differently", async () => {
    for (const [name, changes] of [
      ["engine B", { engineB: { ...twin, formulas: wrongStep(twin) } }],
      ["Uniswap's SDK", { sdk: { ...uniswapSdk, formulas: wrongStep(uniswapSdk) } }],
      ["KirealMath", { math: { ...equals.math, formulas: wrongStep(equals.math) } }],
    ] as const) {
      const { difference, text, lines } = await compare(snapshot, changes);
      expect(difference?.where).toMatch(/^Pool \d, v[34] 0x[0-9a-f]+: the sale of [\d.]+%, \d+ units, step \d+$/);
      expect(difference?.what).toMatch(
        /^swapStep: sqrtPrice \d+, target \d+, liquidity \d+, amountRemaining \d+, feePips \d+$/,
      );
      expect(difference?.answers.map((answer) => answer.name)).toEqual([
        "engine A",
        "engine B",
        "Uniswap's SDK",
        "KirealMath",
      ]);
      expect(difference?.answers.filter(({ differs }) => differs).map((answer) => answer.name)).toEqual([name]);
      expect(text).toContain(`\n* ${name.padEnd(13)}  next `);
      expect(lines.filter((line) => line.endsWith("DIFFERENT")).length).toBeGreaterThan(0);
    }
  });

  it("names the sale if the formulas are the same, but not what comes out", async () => {
    const report = (bytes: Uint8Array) => twin.report(bytes).replace(/^(s,2500,\d+,\d+,\d+)/m, "$10");
    const engine = await compare(snapshot, { engineB: { ...twin, report } });
    expect(engine.difference).toMatchObject({
      where: expect.stringMatching(/^Pool 0, .+: the sale of 25%, \d+ units$/),
      what: "a report about this pool alone",
    });
    const sale: typeof uniswapSdk.sale = async (pool, amount) => {
      const end = await uniswapSdk.sale(pool, amount);
      return { ...end, tick: end.tick - 1 };
    };
    const { difference } = await compare(snapshot, { sdk: { ...uniswapSdk, sale } });
    expect(difference).toMatchObject({
      where: expect.stringMatching(/^Pool 0, .+: the sale of 0\.1%, \d+ units$/),
      what: "how the sale ends",
      answers: [{ name: "engine A" }, { name: "Uniswap's SDK", differs: true }],
    });
  });

  it("names the split if each pool alone is the same", async () => {
    const report = (bytes: Uint8Array) => {
      const text = twin.report(bytes);
      const isWhole = parseSnapshot(bytes).pools.length > 1;
      return isWhole ? text.replace(/^l,(\d+),0,(\d+),/m, "l,$1,0,1$2,") : text;
    };
    const { difference, lines } = await compare(snapshot, { engineB: { ...twin, report } });
    expect(lines[0]).toBe("The whole report: the engines give DIFFERENT ones");
    expect(lines.slice(1).every((line) => line.endsWith("all the same"))).toBe(true);
    expect(difference).toMatchObject({
      where: "the whole report",
      what: expect.stringContaining("how the sale is split"),
    });
    expect(difference?.answers[0]?.text).toMatch(/^l,\d+,0,/);
  });

  it("compares refusals too, and says why a program fails", async () => {
    const damaged = encode("kireal-snapshot,2\n");
    expect(await compare(damaged)).toMatchObject({
      difference: null,
      lines: ["The whole report: both engines give BAD_VERSION"],
    });
    const { text } = await compare(damaged, { engineB: { ...twin, report: () => "BAD_HEADER" } });
    expect(text).toContain("engine A can't read the file: BAD_VERSION");
    expect(text).toContain("* engine B  BAD_HEADER");
    const broken = await compare(snapshot, { engineB: secondEngine("/bin/false") });
    expect(broken.text).toMatch(/: the sale of 0\.1%, \d+ units, step 1\n/);
    expect(broken.text).toContain("* engine B       exit code 1");
    // It ends before it has read this much.
    expect(secondEngine("/bin/false").report(new Uint8Array(2 ** 22))).toBe("exit code 1: ");
  });

  it("asks about a large pool in parts, because engine B only takes 32 MiB", async () => {
    const parts: number[] = [];
    const formulas = async (lines: readonly string[]) => {
      parts.push(lines.length);
      return lines.map(formulaA);
    };
    const large = encode(randomSnapshot(1, { extreme: true }));
    const { difference } = await compare(large, { engineB: { ...twin, formulas } });
    expect(difference).toBeNull();
    expect(Math.max(...parts)).toBe(20_000);
  });

  it("names the pools that only Uniswap can price", async () => {
    const hooked = readable(20).find((bytes) => parseSnapshot(bytes).hooked.length > 0);
    if (!hooked) throw new Error("None of the random snapshots has a pool with a hook");
    const { lines } = await compare(hooked);
    expect(lines[1]).toBe(
      `Only Uniswap's quoter can price a pool with such a hook: ${parseSnapshot(hooked)
        .hooked.map(({ id }) => id)
        .join(", ")}`,
    );
  });
});

describe("engine A, the released engine B, Uniswap's SDK and KirealMath", () => {
  let math: Awaited<ReturnType<typeof kirealMath>>;
  let folder = "";
  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), "kireal-snapshot-"));
    math = await kirealMath();
  });
  afterAll(() => {
    math.stop();
    rmSync(folder, { recursive: true, force: true });
  });

  it("agree on random snapshots, also with amounts and prices at the edges", async () => {
    const judges = { engineB: secondEngine(releasedEngine()), math };
    let pools = 0;
    for (const bytes of readable(12)) {
      const { text, lines } = await compare(bytes, judges);
      expect(text).toBe("");
      pools += lines.filter((line) => line.endsWith("all the same")).length;
    }
    expect(pools).toBeGreaterThan(30);
  });

  it("tells a chain that is gone from a refusal", async () => {
    const formulas = ["tickAtSqrtPrice 4295128739", "tickAtSqrtPrice 1"];
    const gone = await kirealMath();
    try {
      expect(await gone.formulas(formulas)).toEqual(["-887272", "refused"]);
    } finally {
      gone.stop();
    }
    await expect(gone.formulas(formulas)).rejects.toThrow("aggregate3");
  });

  it("can be compared with one command", async () => {
    const script = fileURLToPath(new URL("snapshot.ts", import.meta.url));
    const run = (...args: string[]) =>
      new Promise<{ code: unknown; out: string }>((done) =>
        execFile(process.execPath, [script, ...args], { timeout: 100_000 }, (error, stdout, stderr) =>
          done({ code: error ? (error.code ?? error.signal) : 0, out: stdout + stderr }),
        ),
      );
    // The released engine, except that one of its lines has another number.
    const wrong = join(folder, "wrong-engine");
    writeFileSync(wrong, `#!/bin/sh\n${releasedEngine()} "$@" | sed 's/^face,/face,1/'\n`, { mode: 0o755 });
    const right = await run(FILE);
    expect(right.out).toMatch(
      /Pool 0, v3 0x1+: 15 sales, all the same\nPool 1, v4 0x2+: 15 sales, all the same\nNothing differs\.\n$/,
    );
    expect(right.code).toBe(0);
    const other = await run(FILE, wrong);
    expect(other.out).toMatch(
      /The first difference: Pool 0, v3 0x1+: its report\n.+\n {2}engine A {2}face,(\d+)\n\* engine B {2}face,1\1\n/,
    );
    expect(other.code).toBe(1);
    expect(await run()).toEqual({ code: 64, out: expect.stringContaining("Usage: ") });
    expect(await run("no.snapshot")).toEqual({ code: 70, out: expect.stringContaining("ENOENT") });
  });
});
