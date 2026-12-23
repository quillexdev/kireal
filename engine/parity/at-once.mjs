// Runs both engines on the heaviest snapshot the way the reporter does: first for one report, then for as many at once
// as it makes. It uses the reporter's own programs, so that it can run inside its container (scripts/heaviest.mjs).
//   node at-once.mjs <engine-a.worker.js> <kireal_engine> [reports at once]
import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { cpus } from "node:os";
import { Worker } from "node:worker_threads";
import { heaviest } from "./heaviest-snapshot.mjs";

/** docs/05 section 8, for a report that has the container for itself. */
const TARGET_SECONDS = 3;
/** When the reporter stops an engine (services/reporter/src/engine-a.ts and engine-b.ts). */
const LIMIT_SECONDS = 20;
const MEBIBYTES = 512;

const [worker, program, many = "4"] = process.argv.slice(2);
if (!worker || !program) {
  console.error("Usage: node at-once.mjs <engine-a.worker.js> <kireal_engine> [reports at once]");
  process.exit(64);
}
const snapshot = new Uint8Array(Buffer.from(heaviest()));

function first() {
  return new Promise((done, stop) => {
    const thread = new Worker(worker, { workerData: snapshot, resourceLimits: { maxOldGenerationSizeMb: MEBIBYTES } });
    thread.once("message", ({ result, code }) => (result ? done(Buffer.from(result)) : stop(new Error(code))));
    thread.once("error", stop);
    thread.once("exit", (code) =>
      stop(new Error(`The first engine has ended without a result, with exit code ${code}`)),
    );
  });
}
function second() {
  return new Promise((done, stop) => {
    const limited = `ulimit -v ${MEBIBYTES * 1024} && exec "$0"`;
    const child = spawn("/bin/sh", ["-c", limited, program], { env: {}, stdio: ["pipe", "pipe", "inherit"] });
    const out = [];
    child.stdout.on("data", (part) => out.push(part));
    child.once("error", stop);
    child.once("close", (code) => (code === 0 ? done(Buffer.concat(out)) : stop(new Error(`Exit code ${code}`))));
    child.stdin.end(snapshot);
  });
}
async function timed(run) {
  const start = performance.now();
  const result = await run();
  return { result, seconds: (performance.now() - start) / 1_000 };
}
/** What this process and the programs that it has started hold in memory, in MiB. */
function memory() {
  let sum = 0;
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      const status = readFileSync(`/proc/${pid}/status`, "utf8");
      const isOurs = Number(pid) === process.pid || Number(/^PPid:\s+(\d+)/m.exec(status)?.[1]) === process.pid;
      if (isOurs) sum += Number(/^VmRSS:\s+(\d+)/m.exec(status)?.[1] ?? 0) / 1024;
    } catch {
      // It has ended in the meantime.
    }
  }
  return sum;
}

const problems = [];
console.log(`${(snapshot.length / 2 ** 20).toFixed(1)} MiB, on ${cpus()[0]?.model}`);
for (const count of new Set([1, Number(many)])) {
  let most = 0;
  const watch = setInterval(() => {
    most = Math.max(most, memory());
  }, 20);
  const reports = await Promise.all(Array.from({ length: count }, () => Promise.all([timed(first), timed(second)])));
  clearInterval(watch);
  const [mine, theirs] = [0, 1].map((n) => reports.map((engines) => engines[n].seconds));
  const list = (seconds) => seconds.map((value) => value.toFixed(1)).join(", ");
  console.log(`${count} at once: first engine ${list(mine)} s, second ${list(theirs)} s, ${most.toFixed(0)} MiB`);
  if (reports.some(([a, b]) => !a.result.equals(b.result))) problems.push("The engines differ");
  const allowed = count === 1 ? TARGET_SECONDS : LIMIT_SECONDS;
  if (Math.max(...mine, ...theirs) > allowed) problems.push(`${count} at once take longer than ${allowed} seconds`);
}
for (const problem of problems) console.error(problem);
process.exit(problems.length > 0 ? 1 : 0);
