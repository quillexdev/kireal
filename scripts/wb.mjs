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
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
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
if (pass[0] === "get") {
  const [, from, to] = pass;
  if (!/^[\w./-]+$/.test(from ?? "") || !to) throw new Error("Usage: wb.mjs get <folder in /work> <folder here>");
  const there = ["ssh", "--service", "workbench", "--environment", "rehearsal", "--", "sh", "-s"];
  const { status, stdout, stderr } = spawnSync("railway", there, {
    input: `cd '/work/${from}' && tar -cz . | base64 -w0\n`,
    encoding: "utf8",
    maxBuffer: 1 << 30,
    shell: process.platform === "win32",
  });
  if (status !== 0) throw new Error(`The workbench didn't send ${from}: ${stderr.trim()}`);
  mkdirSync(to, { recursive: true });
  const unpacked = spawnSync("tar", ["-xzf", "-"], { cwd: to, input: Buffer.from(stdout.trim(), "base64") });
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
const ssh = ["ssh", "--service", "workbench", "--environment", "rehearsal", "--"];
const shell = process.platform === "win32";
/** Puts a script on the workbench. SSH takes a file of any size on its input, but only a short command. */
function send(name, text) {
  const place = `/work/sent/${Date.now()}-${process.pid}-${name}`;
  const { status, stderr } = spawnSync("railway", [...ssh, "install", "-D", "/dev/stdin", place], {
    input: text,
    shell,
  });
  if (status === 0) return place;
  console.error(String(stderr));
  process.exit(255);
}
for (const [i, text] of pass.entries()) {
  if (!text?.startsWith("@")) continue;
  const [name, ...rest] = text.slice(1).split(" ");
  const place = send(name.split(/[\\/]/).at(-1), readFileSync(name, "utf8").replaceAll("\r\n", "\n"));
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
  const place = send(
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
const payload = Buffer.from(JSON.stringify(pass)).toString("base64url");
const args = [...ssh, "node", "/opt/run.mjs", "--b64", payload];
mkdirSync(".run/wb", { recursive: true });
const file = `.run/wb/${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}-${process.pid}.log`;
const log = createWriteStream(file);
const child = spawn("railway", args, { shell, stdio: ["ignore", "pipe", "pipe"] });
child.stdout.pipe(log, { end: false });
child.stderr.pipe(log, { end: false });
child.on("close", () => {
  log.end(() => {
    let text = stripVTControlCharacters(readFileSync(file, "utf8").replace(/\r/g, "")).trimEnd();
    const patch = fix ? /^PATCH:(\S+)$/m.exec(text) : null;
    if (patch) {
      const difference = gunzipSync(Buffer.from(patch[1], "base64"));
      if (difference.length > 0) execFileSync("git", ["apply", "--whitespace=nowarn", "-"], { input: difference });
      text = text.replace(patch[0], difference.length > 0 ? "Applied the difference here." : "Nothing to change.");
    }
    const all = text.split("\n").map((line) => (line.length > 400 ? `${line.slice(0, 400)}...` : line));
    const code = /^EXIT:(\d+)$/.exec(all.at(-1) ?? "");
    if (all.length > lines) console.log(`... ${all.length - lines} earlier lines in ${file}`);
    console.log(all.slice(-lines).join("\n"));
    if (!code) {
      console.log("No EXIT line: the connection was lost before the command ended.");
      process.exit(255);
    }
    process.exit(Number(code[1]) > 255 ? 1 : Number(code[1]));
  });
});
