// Runs several commands at the same time and prints each one's output when it ends.
//   node scripts/parallel.mjs "pnpm run lint" "pnpm run test"
//   node scripts/parallel.mjs --recursive typecheck     (that script in every workspace package)
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const jobs = [];
if (args[0] === "--recursive") {
  const script = args[1];
  if (!script) throw new Error("--recursive needs a script name");
  const only = new Set(args.slice(2));
  for (const group of ["packages", "services", "apps"]) {
    if (!existsSync(group)) continue;
    for (const name of readdirSync(group).sort()) {
      const file = join(group, name, "package.json");
      if (!existsSync(file)) continue;
      const manifest = JSON.parse(readFileSync(file, "utf8"));
      if (!manifest.scripts?.[script] || (only.size > 0 && !only.has(manifest.name))) continue;
      jobs.push({ name: `${manifest.name} ${script}`, command: `pnpm run ${script}`, cwd: join(group, name) });
    }
  }
} else {
  for (const command of args) jobs.push({ name: command, command, cwd: "." });
}
if (jobs.length === 0) {
  console.error("Nothing to run.");
  process.exit(1);
}

const limit = Number(process.env.PARALLEL_LIMIT) || Math.max(2, availableParallelism());
const results = [];
let next = 0;

function run(job) {
  return new Promise((done) => {
    const started = Date.now();
    const chunks = [];
    const child = spawn(job.command, { cwd: job.cwd, shell: true, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (d) => chunks.push(d));
    child.stderr.on("data", (d) => chunks.push(d));
    const finish = (code, note) => {
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      const ok = code === 0;
      console.log(`\n===== ${ok ? "PASS" : "FAIL"} ${job.name} (${seconds}s)${note ? ` ${note}` : ""}`);
      process.stdout.write(Buffer.concat(chunks));
      results.push({ name: job.name, ok, seconds });
      done();
    };
    child.on("error", (error) => finish(1, error.message));
    child.on("close", (code, signal) => finish(code ?? 1, signal ? `killed by ${signal}` : ""));
  });
}
async function worker() {
  while (next < jobs.length) await run(jobs[next++]);
}
await Promise.all(Array.from({ length: Math.min(limit, jobs.length) }, worker));

const failed = results.filter((r) => !r.ok);
console.log(
  `\n${results.length - failed.length} of ${results.length} passed.${failed.length ? ` Failed: ${failed.map((r) => r.name).join("; ")}` : ""}`,
);
process.exit(failed.length ? 1 : 0);
