import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type Hex, keccak256 } from "@kireal/engine";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import release from "../../../engine/release.json" with { type: "json" };
import { type Engine, EngineTimeout, engineA } from "./engine-a.ts";
import { engineB, runEngineB, sha256Of } from "./engine-b.ts";
import { EngineHashError, testEngines } from "./self-test.ts";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const vectors = here("../../../engine/vectors");
const vector = <T>(name: string): T => JSON.parse(readFileSync(join(vectors, name), "utf8"));
const snapshotOf = (id: string) => new Uint8Array(readFileSync(join(vectors, `${id}.snapshot`)));
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const bytes = (value: string) => new TextEncoder().encode(value);
const HASHES = vector<Record<string, Hex>>("hashes.json");
const REFUSALS = vector<{ name: string; code: string; snapshot: string }[]>("errors.json");
const CALLS = vector<{ run: string; expect: string }[]>("functions.json");

let folder = "";
/** The released second engine. */
let program = "";
/** Engine A's thread, bundled as in the image. */
let worker: URL;
beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), "kireal-engines-"));
  const bundle = join(folder, "engine-a.worker.mjs");
  execFileSync(process.execPath, [here("../../../scripts/bundle.mjs"), here("./engine-a.worker.ts"), bundle]);
  worker = pathToFileURL(bundle);
  program = await releasedEngine();
}, 180_000);
afterAll(() => rmSync(folder, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

/** The program from the release, with a copy that stays on this computer. Whatever has another hash isn't used. */
async function releasedEngine(): Promise<string> {
  const { sha256 } = release.engine;
  const kept = join(tmpdir(), `kireal_engine-${sha256}`);
  for (const path of [kept, "/work/engine/kireal_engine"]) {
    if (existsSync(path) && (await sha256Of(path)) === sha256) return path;
  }
  const fresh = join(folder, "kireal_engine");
  execFileSync(process.execPath, [here("../fetch-engine.mjs"), here("../../../engine/release.json"), fresh]);
  renameSync(fresh, kept);
  return kept;
}

let count = 0;
/** A small program in place of the second engine. */
function script(body: string): string {
  const path = join(folder, `program-${count++}`);
  writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return path;
}
/** A small thread in place of engine A. */
function thread(body: string): URL {
  const path = join(folder, `thread-${count++}.mjs`);
  writeFileSync(path, `import { parentPort, resourceLimits, workerData } from "node:worker_threads";\n${body}\n`);
  return pathToFileURL(path);
}
const say = async (engine: Engine, snapshot: Uint8Array) => {
  const answer = await engine(snapshot);
  return "result" in answer ? keccak256(answer.result) : answer.code;
};
const EMPTY = new Uint8Array();

describe("both engines", () => {
  it.each(["A", "B"])("give the known hashes and refusals, engine %s, also when many run at once", async (name) => {
    const engine = name === "A" ? engineA(worker) : engineB(program);
    const reports = await Promise.all(Object.keys(HASHES).map((id) => say(engine, snapshotOf(id))));
    expect(reports).toEqual(Object.values(HASHES));
    const refusals = await Promise.all(REFUSALS.map(({ snapshot }) => say(engine, bytes(snapshot))));
    expect(refusals).toEqual(REFUSALS.map(({ code }) => code));
  });
});

describe("engine A", () => {
  it("is stopped when it needs too long", async () => {
    // A thread that counts for ever, in memory that this test can see.
    const memory = new Int32Array(new SharedArrayBuffer(4));
    const endless = thread("const n = new Int32Array(workerData.buffer); for (;;) Atomics.add(n, 0, 1);");
    const started = performance.now();
    await expect(engineA(endless, 1_000)(new Uint8Array(memory.buffer))).rejects.toThrow(new EngineTimeout("A", 1_000));
    expect(performance.now() - started).toBeLessThan(5_000);
    await sleep(500);
    const counted = Atomics.load(memory, 0);
    expect(counted).toBeGreaterThan(0);
    await sleep(200);
    expect(Atomics.load(memory, 0)).toBe(counted);
  });

  it("has at most 512 MiB of memory", async () => {
    const limits = thread("parentPort.postMessage({ code: String(resourceLimits.maxOldGenerationSizeMb) });");
    expect(await engineA(limits)(EMPTY)).toEqual({ code: "512" });
  });

  it("reports a crash, an early end and too much memory, and leaves this process alone", async () => {
    const run = (body: string) => engineA(thread(body), 30_000)(EMPTY);
    await expect(run('throw new TypeError("a bug")')).rejects.toThrow(new TypeError("a bug"));
    await expect(run("process.exit(3)")).rejects.toThrow("Engine A ended with code 3, without a word");
    await expect(run("")).rejects.toThrow("Engine A ended with code 0, without a word");
    const greedy = "const all = []; for (;;) all.push(new Array(1_000_000).fill(Math.random()));";
    await expect(run(greedy)).rejects.toMatchObject({ code: "ERR_WORKER_OUT_OF_MEMORY" });
    await expect(engineA(new URL("missing.mjs", worker))(EMPTY)).rejects.toThrow(/missing\.mjs/);
  });
});

describe("engine B", () => {
  it("gets none of this process's variables, and at most 512 MiB", async () => {
    vi.stubEnv("DATABASE_URL", "postgresql://user:hunter2@host/db");
    const answer = await engineB(script("ulimit -v; exec env"))(EMPTY);
    const [memory, ...variables] = "result" in answer ? text(answer.result).trimEnd().split("\n") : [];
    expect(memory).toBe("524288");
    // The shell itself may set these.
    expect(variables.filter((line) => !/^(PWD|OLDPWD|SHLVL|_)=/.test(line))).toEqual([]);
  });

  it("is stopped when it needs too long", async () => {
    const pid = join(folder, "pid");
    const slow = script(`echo $$ > ${pid}; echo "half a result"; exec sleep 60`);
    const started = performance.now();
    await expect(engineB(slow, 1_000)(EMPTY)).rejects.toThrow(new EngineTimeout("B", 1_000));
    expect(performance.now() - started).toBeLessThan(5_000);
    // Signal 0 only asks whether the process still exists.
    expect(() => process.kill(Number(readFileSync(pid, "utf8")), 0)).toThrow(/ESRCH/);
  });

  it("only refuses with a known code and the exit code that belongs to it", async () => {
    const ending = (code: string, exit: number) => engineB(script(`echo ${code} >&2; exit ${exit}`))(EMPTY);
    expect(await ending("OVERFLOW", 3)).toEqual({ code: "OVERFLOW" });
    expect(await ending("NOTHING_SELLABLE", 4)).toEqual({ code: "NOTHING_SELLABLE" });
    await expect(ending("OVERFLOW", 2)).rejects.toThrow("Engine B ended with code 2: OVERFLOW");
    await expect(ending("NO_SUCH_CODE", 2)).rejects.toThrow("Engine B ended with code 2: NO_SUCH_CODE");
    // An API code isn't an engine's code.
    await expect(ending("NO_POOLS", 2)).rejects.toThrow("Engine B ended with code 2: NO_POOLS");
    await expect(ending("", 1)).rejects.toThrow("Engine B ended with code 1: ");
  });

  it("reports a crash, also after half a result", async () => {
    await expect(engineB(script("echo kireal-result,1; kill -SEGV $$"))(EMPTY)).rejects.toThrow(
      "Engine B ended with SIGSEGV",
    );
    await expect(engineB(script("echo kireal-result,1; exit 101"))(EMPTY)).rejects.toThrow(
      "Engine B ended with code 101",
    );
    await expect(engineB(join(folder, "missing"))(EMPTY)).rejects.toThrow(/Engine B ended with code 127/);
  });

  it("may refuse a large file before it has read all of it", async () => {
    const early = script("echo BAD_HEADER >&2; exit 2");
    expect(await engineB(early)(new Uint8Array(8 << 20))).toEqual({ code: "BAD_HEADER" });
  });

  it("is stopped when it writes without end", async () => {
    const started = performance.now();
    await expect(engineB(script("exec yes"), 30_000)(EMPTY)).rejects.not.toBeInstanceOf(EngineTimeout);
    await expect(engineB(script("exec yes >&2"), 30_000)(EMPTY)).rejects.not.toBeInstanceOf(EngineTimeout);
    expect(performance.now() - started).toBeLessThan(20_000);
  });

  it("never passes on a part of its output as the result", async () => {
    // One byte more than the limit. The program is done before anybody could stop it.
    const wordy = engineB(script("exec head -c 1048577 /dev/zero"));
    const answers = await Promise.allSettled(Array.from({ length: 5 }, () => wordy(EMPTY)));
    const lengths = answers.map((a) =>
      a.status === "fulfilled" && "result" in a.value ? a.value.result.length : null,
    );
    expect(lengths).toEqual([null, null, null, null, null]);
  });
});

describe("the test before the first report", () => {
  const { sha256 } = release.engine;
  const real = () => ({ a: engineA(worker), b: engineB(program) });
  /** The last amount of a result is one unit higher. */
  const offByOne =
    (engine: Engine): Engine =>
    async (snapshot) => {
      const answer = await engine(snapshot);
      if ("code" in answer) return answer;
      const changed = text(answer.result).replace(
        /(\d+)\n(end,\d+\n)$/,
        (_, out, end) => `${BigInt(out) + 1n}\n${end}`,
      );
      return { result: bytes(changed) };
    };

  it("passes with the released engine, over every vector", async () => {
    const counts = { reports: Object.keys(HASHES).length, refusals: REFUSALS.length, calls: CALLS.length };
    expect(counts).toEqual({ reports: 7, refusals: 23, calls: 29 });
    expect(await testEngines(real(), { program, vectors }, sha256)).toEqual(counts);
  });

  it("refuses a program with another hash before it runs", async () => {
    const run = vi.fn<Engine>();
    const wrong = testEngines({ a: run, b: run }, { program: script("exit 0"), vectors }, sha256);
    await expect(wrong).rejects.toThrow(EngineHashError);
    expect(run).not.toHaveBeenCalled();
  });

  it("fails if one engine is off by one unit, or refuses for another reason", async () => {
    const { a, b } = real();
    const test = (engines: { a: Engine; b: Engine }) => testEngines(engines, { program, vectors }, sha256);
    await expect(test({ a: offByOne(a), b })).rejects.toThrow(/failed their own test\. S1 in engine a: 0x/);
    await expect(test({ a, b: offByOne(b) })).rejects.toThrow(/failed their own test\. S1 in engine b: 0x/);
    const careless: Engine = async (snapshot) => {
      const answer = await b(snapshot);
      return "code" in answer && answer.code === "BAD_ORDER" ? { code: "BAD_LINE" } : answer;
    };
    await expect(test({ a, b: careless })).rejects.toThrow(/in engine b: BAD_LINE instead of BAD_ORDER/);
    const crashing: Engine = async () => {
      throw new Error("Engine B ended with SIGSEGV");
    };
    await expect(test({ a, b: crashing })).rejects.toThrow("Engine B ended with SIGSEGV");
  });

  it("fails if one formula of the second engine is off by one, or has no answer", async () => {
    const line = CALLS.findIndex(({ expect }) => /^\d+$/.test(expect));
    const { run, expect: right } = CALLS[line] as (typeof CALLS)[number];
    const changed = async (filter: string) => {
      const other = script(`if [ "$1" = math ]; then ${program} math | ${filter}; else exec ${program}; fi`);
      return testEngines(real(), { program: other, vectors }, await sha256Of(other));
    };
    // Without a change it still passes, so the failures below come from the changes.
    expect(await changed("cat")).toMatchObject({ calls: CALLS.length });
    const wrong = BigInt(right) + 1n;
    await expect(changed(`sed '${line + 1}s/.*/${wrong}/'`)).rejects.toThrow(
      `The engines failed their own test. ${run} in engine b: ${wrong} instead of ${right}`,
    );
    await expect(changed("head -n 5")).rejects.toThrow(/in engine b: \S* instead of/);
  });

  it("compares each engine with the specification, so both can't be wrong in the same way", async () => {
    const other = join(folder, "vectors");
    cpSync(vectors, other, { recursive: true });
    const [first, ...rest] = CALLS;
    const calls = [{ ...first, expect: `${first?.expect}1` }, ...rest];
    writeFileSync(join(other, "functions.json"), JSON.stringify(calls));
    const { run, expect: right } = CALLS[0] as (typeof CALLS)[number];
    const said = (engine: string) => `${run} in engine ${engine}: ${right} instead of ${right}1`;
    await expect(testEngines(real(), { program, vectors: other }, sha256)).rejects.toThrow(
      `${said("a")}; ${said("b")}`,
    );
  });

  it("asks the released program for its formulas in one go", async () => {
    const { exit, signal, out, err } = await runEngineB(program, ["math"], bytes("mulDiv 7 3 2\nmulDiv 1 1 0\n"));
    expect({ exit, signal, out: text(out), err }).toEqual({ exit: 0, signal: null, out: "10\nDIV_ZERO\n", err: "" });
  });
});
