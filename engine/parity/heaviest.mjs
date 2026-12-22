// Times both engines on the heaviest snapshot that the format allows: 8 pools with 20,000 ticks each, every size
// crossing all of them. The second engine has to stay within 3 seconds and 512 MiB, see docs/05 section 8.
//   node engine/parity/heaviest.mjs <binary>
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { computeReport, MAX_POOLS, MAX_TICKS, sqrtPriceAtTick } from "../../packages/engine/src/index.ts";
import { random } from "../vectors/random.mjs";

const SECONDS = 3;
const MEBIBYTES = 512;
const binary = process.argv[2];

/**
 * Every pool starts at a high price, seen from the token being sold, and has ticks down to the end of the range. Even
 * the smallest size is more than all of them can absorb. A higher start or more supply would overflow the face value.
 */
function heaviest() {
  const r = random(500_000_000);
  const rows = [];
  const step = 69;
  for (let n = 0; n < MAX_POOLS; n++) {
    const down = n % 2 === 0;
    const kind = n < MAX_POOLS / 2 ? "v3" : "v4";
    const tick = down ? 500_000 : -500_000;
    const id = `0x${String(n + 1).padStart(kind === "v3" ? 40 : 64, "0")}`;
    rows.push(
      `p,${kind},${id},${down ? 1 : 0},${sqrtPriceAtTick(tick) + 1n},${tick},${1n << 100n},3000,1,${MAX_TICKS}`,
    );
    const lowest = down ? -885_000 : 885_000 - (MAX_TICKS - 1) * step;
    for (let i = 0; i < MAX_TICKS; i++) {
      // One of each pair of ticks takes away what the other one added.
      const net = (1n << 90n) + r.bits(20);
      rows.push(`i,${lowest + i * step},${i % 2 === 0 ? net : -net}`);
    }
  }
  const head = ["kireal-snapshot,1", "chain,4663", "block,1,1700000000", `token,0x${"1".repeat(40)},18`];
  const quote = `quote,0x${"0".repeat(40)},18`;
  return `${[...head, quote, `supply,${1n << 180n}`, ...rows, `end,${rows.length}`].join("\n")}\n`;
}

const folder = mkdtempSync(join(tmpdir(), "heaviest-"));
try {
  const text = heaviest();
  const file = join(folder, "snapshot");
  writeFileSync(file, text);
  let started = performance.now();
  const mine = Buffer.from(computeReport(Buffer.from(text)).result);
  const typescript = performance.now() - started;

  // The kernel refuses more memory than the limit, so a run that ends well has stayed below it.
  const limited = spawnSync("bash", ["-c", `ulimit -v ${MEBIBYTES * 1024}; exec "$0" < "$1"`, binary, file], {
    maxBuffer: 2 ** 28,
  });
  if (limited.status !== 0) throw new Error(`Exit code ${limited.status} with ${MEBIBYTES} MiB: ${limited.stderr}`);
  if (!mine.equals(limited.stdout)) throw new Error("The engines differ on the heaviest snapshot");

  const runs = [];
  let peak = 0;
  for (let i = 0; i < 5; i++) {
    started = performance.now();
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
  const slowest = Math.max(...runs) / 1000;
  const seconds = runs.map((ms) => (ms / 1000).toFixed(2)).join(", ");
  console.log(`${(text.length / 2 ** 20).toFixed(1)} MiB, ${mine.length} bytes of result, the same in both engines`);
  console.log(`TypeScript ${(typescript / 1000).toFixed(2)} s, second engine ${seconds} s, ${peak.toFixed(0)} MiB`);
  if (slowest > SECONDS) throw new Error(`Slower than ${SECONDS} seconds`);
} finally {
  rmSync(folder, { recursive: true, force: true });
}
