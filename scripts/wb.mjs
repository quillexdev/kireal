// Runs checks on the workbench from this computer. Nothing runs here except the SSH connection.
//   node scripts/wb.mjs "<command>" ["<command>" ...]       on HEAD, all at the same time
//   node scripts/wb.mjs @<script.sh> ...                    runs a script from this computer; "@file args" passes them
//   node scripts/wb.mjs --at <ref> "<command>" ...
//   node scripts/wb.mjs --dirty[=path,path] "<command>" ...  each command gets its own copy of HEAD, with the changes
//                                                           of this computer that aren't committed yet, and with
//                                                           files in .run that are named
//   node scripts/wb.mjs --detach "<command>" ...            prints JOB:<id>
//   node scripts/wb.mjs status <job> | log <job> [lines] [n] | list | stop <job>
//   node scripts/wb.mjs get <folder in /work> <folder here>   brings files here, such as pictures
//   node scripts/wb.mjs fix          formats HEAD there, writes the vectors again, and applies the difference here
// The full output goes to .run/wb/. The last lines and EXIT:<code> are printed.
// A job goes on if the connection breaks. It's stopped when nobody has waited for it for five minutes.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { stripVTControlCharacters } from "node:util";
import { gunzipSync, gzipSync } from "node:zlib";

const argv = process.argv.slice(2);
let at = "",
  lines = 60,
  dirty = null,
  fix = false;
const pass = [];
// It formats a copy, because the checkout is shared with other jobs.
const FIX =
  'set -e; D=$(mktemp -d /work/fix-XXXXXX); trap "rm -rf $D" EXIT; T=$PWD; git archive HEAD | tar -x -C $D; ln -s $T/node_modules $D/node_modules; cd $D; git init -q; git add -A; ' +
  "(pnpm exec biome check --write --colors=off --max-diagnostics=40 . || true); " +
  "if [ -f contracts/foundry.toml ]; then (cd contracts && forge fmt src lens test script 2>&1 || true); fi; if [ -f engine/rust/Cargo.toml ]; then (cd engine/rust && cargo fmt 2>&1 || true); fi; " +
  "node engine/vectors/extract.mjs; git add -N .; " +
  'git diff --stat | tail -1; echo "PATCH:$(git diff --binary | gzip -9 | base64 -w0)"';
while (argv.length) {
  const a = argv.shift();
  if (a === "--at") at = argv.shift();
  else if (a === "--lines") lines = Number(argv.shift());
  else if (/^--dirty(=|$)/.test(a)) dirty = a.split("=")[1]?.split(",") ?? ["."];
  else if (a === "fix") {
    fix = true;
    pass.push(FIX);
  } else {
    pass.push(a);
    if (!a.startsWith("--")) {
      pass.push(...argv.splice(0));
    } else if (a === "--timeout") pass.push(argv.shift());
  }
}

const windows = process.platform === "win32";
/** Tests have shorter seconds. */
const SECOND = Number(process.env.WB_SECOND ?? 1_000);
const sleep = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * SECOND));
/** The last line of whatever the workbench's runner has to say. */
const isComplete = (_code, text) => /(^|\n)(EXIT:\d+|RUNNING \S+)\s*$/.test(text);

/**
 * Runs a command on the workbench. Connections are refused or hang without an end now and then, so it's asked again.
 * Everything that comes here may be done twice.
 */
async function ask(command, input, seconds, isAnswer = (code) => code === 0) {
  let problem = "";
  for (let i = 0; i < 5; i++) {
    await sleep(i * 5);
    const there = ["ssh", "--service", "workbench", "--environment", "rehearsal", "--", ...command];
    const child = spawn("railway", there, { shell: windows, detached: !windows });
    // A connection that ends early doesn't take the rest of its input.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    const [out, err] = [[], []];
    child.stdout.on("data", (data) => out.push(data));
    child.stderr.on("data", (data) => err.push(data));
    const end = new Promise((resolve) => child.on("error", resolve).on("close", resolve));
    const code = await Promise.race([end, sleep(seconds).then(() => "It hangs.")]);
    if (code === "It hangs.") {
      const [name, ...args] = windows ? ["taskkill", "/t", "/f", "/pid", child.pid] : ["kill", "-9", "--", -child.pid];
      spawnSync(name, args.map(String), { stdio: "ignore" });
    }
    const text = Buffer.concat(out).toString();
    if (isAnswer(code, text)) return text;
    problem = `${code} ${Buffer.concat(err).toString().trim()}`;
  }
  console.error(`The workbench can't be reached: ${problem}`);
  process.exit(255);
}

if (pass[0] === "get") {
  const [, from, to] = pass;
  if (!/^[\w./-]+$/.test(from ?? "") || !to) throw new Error("Usage: wb.mjs get <folder in /work> <folder here>");
  const packed = await ask(["sh", "-s"], `cd '/work/${from}' && tar -cz . | base64 -w0\n`, 300);
  mkdirSync(to, { recursive: true });
  const unpacked = spawnSync("tar", ["-xzf", "-"], { cwd: to, input: Buffer.from(packed.trim(), "base64") });
  console.log(unpacked.status === 0 ? `${from} is in ${to}` : "The files can't be unpacked");
  process.exit(unpacked.status ?? 1);
}
const query = ["status", "log", "list", "stop"].includes(pass[0]);
if (!query) {
  const head = execFileSync("git", ["rev-parse", at || "HEAD"], { encoding: "utf8" }).trim();
  if (!at) {
    const pushed = execFileSync("git", ["branch", "-r", "--contains", head], { encoding: "utf8" }).trim();
    if (!pushed) {
      console.error("HEAD isn't pushed yet.");
      process.exit(2);
    }
  }
  const i = pass.findIndex((x, n) => !x.startsWith("--") && pass[n - 1] !== "--timeout");
  pass.splice(i, 0, head);
}
/** Puts a script on the workbench. SSH takes a file of any size on its input, but only a short command. */
async function send(name, text) {
  const place = `/work/sent/${Date.now()}-${process.pid}-${name}`;
  await ask(["install", "-D", "/dev/stdin", place], text, 120);
  return place;
}
for (const [i, text] of pass.entries()) {
  if (!text?.startsWith("@")) continue;
  const [name, ...rest] = text.slice(1).split(" ");
  const place = await send(name.split(/[\\/]/).at(-1), readFileSync(name, "utf8").replaceAll("\r\n", "\n"));
  pass[i] = ["bash", place, ...rest].join(" ");
}
if (dirty) {
  const list = (...command) => execFileSync("git", [...command, "--", ...dirty], { encoding: "utf8" }).split("\0");
  // Whatever differs from HEAD, staged or not. Files that are gone here are removed there too.
  const changed = list("diff", "--name-only", "--no-renames", "-z", "HEAD");
  const names = new Set([...changed, ...list("ls-files", "-z", "-o", "--exclude-standard")].filter(Boolean));
  // Scripts for a single try live in .run, which git ignores. They're sent if they're named.
  for (const path of dirty.filter((one) => one.startsWith(".run/"))) {
    const isFile = statSync(path).isFile();
    for (const name of isFile ? [path] : readdirSync(path).map((one) => `${path}/${one}`)) names.add(name);
  }
  const files = [...names].map((name) => [
    name,
    existsSync(name) && statSync(name).isFile() ? readFileSync(name).toString("base64") : null,
  ]);
  // Runs the command on its input in a copy of the checkout. The workspace's own links are relative, so in the copy
  // they lead to the copy's packages.
  const place = await send(
    "copy.sh",
    `COMMAND=$(cat)
set -e
D=$(mktemp -d /work/copy-XXXXXX)
trap 'rm -rf $D' EXIT
T=$PWD
(git ls-files; ls -d contracts/node_modules packages/*/node_modules services/*/node_modules apps/*/node_modules) | tar -c -T - | tar -x -C $D
ln -s $T/node_modules $D/node_modules
cd $D
cat > .unpack.mjs <<'SCRIPT'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { gunzipSync } from "node:zlib";
for (const [path, content] of JSON.parse(gunzipSync(Buffer.from(readFileSync(0, "utf8"), "base64")))) {
  rmSync(path, { force: true });
  mkdirSync(dirname(path), { recursive: true });
  if (content !== null) writeFileSync(path, Buffer.from(content, "base64"));
}
rmSync(".unpack.mjs");
SCRIPT
node .unpack.mjs <<'FILES'
${gzipSync(JSON.stringify(files)).toString("base64")}
FILES
git init -q
export pnpm_config_verify_deps_before_run=false
set +e
bash -c "$COMMAND"
exit $?
`,
  );
  console.log(`Sent ${files.length} changed files.`);
  for (let i = pass.length - 1; i >= 0 && !/^[0-9a-f]{40}$/.test(pass[i]); i--)
    pass[i] = `bash ${place} <<'COMMAND'\n${pass[i]}\nCOMMAND`;
}
mkdirSync(".run/wb", { recursive: true });
const file = `.run/wb/${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}-${process.pid}.log`;
const encode = (args) => Buffer.from(JSON.stringify(args)).toString("base64url");
const answer = query ? await ask(["node", "/opt/run.mjs", "--b64", encode(pass)], "", 60, isComplete) : await run();
let text = stripVTControlCharacters(answer.replace(/\r/g, "").replace(/\n# run \d+-\d+/g, "")).trimEnd();
writeFileSync(file, `${text}\n`);
const patch = fix ? /^PATCH:(\S+)$/m.exec(text) : null;
if (patch) {
  const difference = gunzipSync(Buffer.from(patch[1], "base64"));
  if (difference.length > 0) execFileSync("git", ["apply", "--whitespace=nowarn", "-"], { input: difference });
  text = text.replace(patch[0], difference.length > 0 ? "Applied the difference here." : "Nothing to change.");
}
const all = text.split("\n").map((line) => (line.length > 400 ? `${line.slice(0, 400)}...` : line));
if (all.length > lines) console.log(`... ${all.length - lines} earlier lines in ${file}`);
console.log(all.slice(-lines).join("\n"));
process.exit(Math.min(Number(/^EXIT:(\d+)$/.exec(all.at(-1))[1]), 255));

/** Starts the commands and waits for them, however many connections that takes. Returns all of their output. */
async function run() {
  // For a shell it's only a comment. The workbench finds the job by it.
  const mark = `# run ${process.pid}-${Date.now()}`;
  pass[pass.length - 1] += `\n${mark}`;
  const detached = pass.includes("--detach");
  const args = encode(
    detached ? pass : ["--detach", ...(pass.includes("--timeout") ? [] : ["--timeout", "600"]), ...pass],
  );
  const request = `(${waitThere})(${JSON.stringify({ mark, args, seconds: detached ? 0 : (60 * SECOND) / 1_000 })});\n`;
  for (let last = ""; ; ) {
    const text = await ask(["node", "-"], request, 100, isComplete);
    const [, id] = /(?:^|\n)RUNNING (\S+)\s*$/.exec(text) ?? [];
    if (!id) return text;
    if (detached) return `JOB:${id}\n\nEXIT:0`;
    if (id !== last) console.log(`JOB:${id} is running.`);
    last = id;
  }
}

/** Runs on the workbench. Starts the job if nobody has yet, waits for it a while, and prints its output at the end. */
async function waitThere({ mark, args, seconds }) {
  const { existsSync, readdirSync, readFileSync, writeFileSync } = await import("node:fs");
  const { spawn, spawnSync } = await import("node:child_process");
  process.chdir(existsSync("/data") ? "/data/jobs" : "/work/jobs");
  const runner = (...args) => {
    return spawnSync("node", ["/opt/run.mjs", ...args], { encoding: "utf8", maxBuffer: 1 << 30 }).stdout;
  };
  const read = (name) => (existsSync(name) ? readFileSync(name, "utf8") : "");
  let id = readdirSync(".").find((one) => read(`${one}/job.json`).includes(mark));
  if (!id) {
    id = /^JOB:(\S+)$/m.exec(runner("--b64", args))[1];
    // Without a connection for five minutes, nobody waits for it any more.
    const guard = `while sleep 20 && grep -q '"state": "running"' job.json; do
      [ $(($(date +%s) - $(stat -c %Y watched))) -gt 300 ] && exec node /opt/run.mjs stop ${id}
    done`;
    if (seconds > 0) spawn("sh", ["-c", guard], { cwd: id, detached: true, stdio: "ignore" }).unref();
  }
  for (const end = Date.now() + seconds * 1_000; Date.now() < end; ) {
    writeFileSync(`${id}/watched`, "");
    if (/"state": "(done|stopped)"/.test(read(`${id}/job.json`))) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const state = runner("status", id);
  // The runner may be writing the file at this moment.
  if (!state.startsWith(`job ${id}`) || /^RUNNING$/m.test(state)) return console.log(`RUNNING ${id}`);
  const { commands, results } = JSON.parse(read(`${id}/job.json`));
  const parts = commands.map((command, i) => {
    const output = read(`${id}/${i + 1}.log`).slice(`$ ${command}\n`.length);
    const { code, seconds } = results[i] ?? { code: "stopped", seconds: "?" };
    if (commands.length === 1) return output;
    return `\n===== ${code === 0 ? "PASS" : `FAIL (${code})`} [${i + 1}] ${command} (${seconds}s)\n${output}`;
  });
  console.log(`${read(`${id}/0.log`)}${parts.join("")}\n${state}`);
}
