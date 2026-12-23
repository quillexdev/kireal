// Times both engines on the heaviest snapshot that the format allows. Both have to stay within 3 seconds, and the second
// one within 512 MiB, see docs/05 section 8. That limit is meant for the reporter, where scripts/heaviest.mjs measures it.
//   node engine/parity/heaviest.mjs <binary>
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { computeReport, MAX_POOLS, MAX_TICKS, sqrtPriceAtTick } from "../../packages/engine/src/index.ts";
import { HIGH, heaviest, LOW, POOLS, TICKS } from "./heaviest-snapshot.mjs";

const SECONDS = 3;
const MEBIBYTES = 512;
const binary = process.argv[2];

const isHeaviest = POOLS === MAX_POOLS && TICKS === MAX_TICKS;
if (!isHeaviest || HIGH !== sqrtPriceAtTick(500_000) || LOW !== sqrtPriceAtTick(-500_000)) {
  throw new Error("engine/parity/heaviest-snapshot.mjs no longer fits the engine");
}

const folder = mkdtempSync(join(tmpdir(), "heaviest-"));
try {
  const text = heaviest();
  const file = join(folder, "snapshot");
  writeFileSync(file, text);
  // Other jobs on the same computer can only make a run slower, so the fastest one counts.
  let mine = Buffer.alloc(0);
  const first = Array.from({ length: 3 }, () => {
    const started = performance.now();
    mine = Buffer.from(computeReport(Buffer.from(text)).result);
    return performance.now() - started;
  });

  // The kernel refuses more memory than the limit, so a run that ends well has stayed below it.
  const limited = spawnSync("bash", ["-c", `ulimit -v ${MEBIBYTES * 1024}; exec "$0" < "$1"`, binary, file], {
    maxBuffer: 2 ** 28,
  });
  if (limited.status !== 0) throw new Error(`Exit code ${limited.status} with ${MEBIBYTES} MiB: ${limited.stderr}`);
  if (!mine.equals(limited.stdout)) throw new Error("The engines differ on the heaviest snapshot");

  const runs = [];
  let peak = 0;
  for (let i = 0; i < 5; i++) {
    const started = performance.now();
    const child = spawn(binary, [], { stdio: [openSync(file, "r"), "ignore", "inherit"] });
    const watch = setInterval(() => {
      try {
        const [, size] = /VmHWM:\s+(\d+)/.exec(readFileSync(`/proc/${child.pid}/status`, "utf8")) ?? [];
        peak = Math.max(peak, Number(size ?? 0) / 1024);
      } catch {}
    }, 5);
    await new Promise((done, stop) => child.on("error", stop).on("exit", done));
    runs.push(performance.now() - started);
    clearInterval(watch);
  }
  const seconds = (times) => times.map((ms) => (ms / 1000).toFixed(2)).join(", ");
  console.log(`${(text.length / 2 ** 20).toFixed(1)} MiB, ${mine.length} bytes of result, the same in both engines`);
  console.log(`TypeScript ${seconds(first)} s, second engine ${seconds(runs)} s, ${peak.toFixed(0)} MiB`);
  if (Math.max(Math.min(...first), Math.min(...runs)) > SECONDS * 1000)
    throw new Error(`Slower than ${SECONDS} seconds`);
} finally {
  rmSync(folder, { recursive: true, force: true });
}
