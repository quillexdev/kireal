// Builds the second engine, runs every check on exactly that binary, and prints it with its verdict. It runs on the
// workbench. scripts/engine-release.mjs starts it and publishes what it prints.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const PARTS = 8;
const root = fileURLToPath(new URL("../../", import.meta.url));
const rust = join(root, "engine/rust");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
if (git("status", "--porcelain") !== "") throw new Error("Only a clean checkout can be released");
const sourceCommit = git("rev-parse", "HEAD");
const version = /^version = "(.+)"$/m.exec(readFileSync(join(rust, "Cargo.toml"), "utf8"))?.[1];
if (!version) throw new Error("Cargo.toml has no version");

/** What docs/05 section 5.2 lists, and how this engine is checked for it. The website shows exactly this. */
const PROPERTIES = [
  [
    "E1",
    "A product divided by a number is exact, or refused when it needs more than 256 bits",
    "1,000,000 random cases against a separate multiplication",
  ],
  ["E2", "Rounding up and rounding down differ by one unit at most", "200,000 random price ranges"],
  ["E3", "A step never takes more than what is left, and never passes its target price", "200,000 random steps"],
  [
    "E4",
    "A sale matches Uniswap step by step",
    "20,000 random reports, the same as the first engine, which matched Uniswap's own contracts in 1,049 sales",
  ],
  ["E5", "Every tick has a price inside Uniswap's range", "all 1,774,545 ticks"],
  ["E6", "Prices rise with every tick, and each price leads back to its tick", "all 1,774,545 ticks"],
  [
    "C1",
    "The two reserves of a launch curve, multiplied, never fall below where they started",
    "20,000 random curves with up to 19 trades each",
  ],
  [
    "C2",
    "A launch curve holds exactly the ETH that went in, less what came out",
    "20,000 random curves with up to 19 trades each",
  ],
  ["C3", "A launch curve can always pay every seller", "20,000 random curves with up to 19 trades each"],
  ["V1", "The amount that has vested never goes down", "50,000 random schedules"],
  ["V2", "Vesting never passes the total, and reaches it at the end", "50,000 random schedules"],
];

const folder = mkdtempSync(join(tmpdir(), "engine-release-"));
function run(name, command, args, { cwd = root, env = {} } = {}) {
  return new Promise((done, stop) => {
    const started = performance.now();
    const output = [];
    const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (chunk) => output.push(chunk));
    child.stderr.on("data", (chunk) => output.push(chunk));
    child.on("error", stop);
    child.on("close", (code) => {
      const text = Buffer.concat(output).toString();
      const ok = code === 0;
      console.log(`\n${ok ? "PASS" : "FAIL"} ${name} (${((performance.now() - started) / 1000).toFixed(1)} s)`);
      console.log(ok ? text.trimEnd().split("\n").slice(-60).join("\n") : text);
      if (ok) done(text);
      else stop(new Error(`${name} failed with exit code ${code}`));
    });
  });
}
/** Builds a copy of the source in its own folder, so that a path that slips into the binary shows. */
async function build(place) {
  const cwd = join(folder, place, "rust");
  mkdirSync(cwd, { recursive: true });
  cpSync(rust, cwd, { recursive: true, filter: (file) => !file.endsWith("target") });
  const target = join(folder, place, "target");
  await run(`build in ${place}`, "cargo", ["build", "--release", "--locked"], {
    cwd,
    env: { CARGO_TARGET_DIR: target },
  });
  return join(target, "x86_64-unknown-linux-musl/release/kireal_engine");
}

try {
  const [binary, again] = await Promise.all([build("one"), build("another/deeper")]);
  const bytes = readFileSync(binary);
  if (!bytes.equals(readFileSync(again))) throw new Error("Two builds of the same source gave different binaries");
  const engineSha256 = createHash("sha256").update(bytes).digest("hex");
  console.log(`\n${engineSha256}  ${bytes.length} bytes, twice the same`);

  // The timing runs alone. The other checks would slow it down.
  await run("heaviest snapshot", "node", ["engine/parity/heaviest.mjs", binary]);
  await Promise.all([
    run("format", "cargo", ["fmt", "--check"], { cwd: rust }),
    run("lint", "cargo", ["clippy", "--locked", "--all-targets", "--", "-D", "warnings"], { cwd: rust }),
    run("tests", "cargo", ["test", "--locked"], { cwd: rust, env: { CARGO_TARGET_DIR: join(folder, "tests") } }),
    ...Array.from({ length: PARTS }, (_, i) =>
      run(`comparison ${i + 1}/${PARTS}`, "node", ["engine/parity/compare.mjs", binary, `${i + 1}/${PARTS}`]),
    ),
  ]);

  const verdict = {
    level: "rust",
    version,
    engineSha256,
    sourceCommit,
    rattleCommit: null,
    axioms: [],
    provedAt: null,
    testedAt: new Date().toISOString(),
    properties: PROPERTIES.map(([id, statement, evidence]) => ({ id, statement, status: "tested", evidence })),
  };
  const release = gzipSync(JSON.stringify({ verdict, binary: bytes.toString("base64") }));
  console.log(`\nRELEASE:${release.toString("base64")}`);
} finally {
  rmSync(folder, { recursive: true, force: true });
}
