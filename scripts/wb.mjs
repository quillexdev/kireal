// Runs checks on the workbench from this computer. Nothing runs here except the SSH connection.
//   node scripts/wb.mjs "<command>" ["<command>" ...]       on HEAD, all at the same time
//   node scripts/wb.mjs @<script.sh> ...                    runs a script from this computer; "@file args" passes them
//   node scripts/wb.mjs --at <ref> "<command>" ...
//   node scripts/wb.mjs --detach "<command>" ...            prints JOB:<id>
//   node scripts/wb.mjs status <job> | log <job> [lines] [n] | list | stop <job>
//   node scripts/wb.mjs fix          formats HEAD there, writes the vectors again, and applies the difference here
// The full output goes to .run/wb/. The last lines and EXIT:<code> are printed.
import { execFileSync, spawn } from "node:child_process";
import { createWriteStream, mkdirSync, readFileSync } from "node:fs";
import { stripVTControlCharacters } from "node:util";
import { gunzipSync, gzipSync } from "node:zlib";

const argv = process.argv.slice(2);
let at = "",
  lines = 60,
  fix = false;
const pass = [];
// It formats a copy, because the checkout is shared with other jobs.
const FIX =
  'set -e; D=$(mktemp -d /work/fix-XXXXXX); trap "rm -rf $D" EXIT; T=$PWD; git archive HEAD | tar -x -C $D; ln -s $T/node_modules $D/node_modules; cd $D; git init -q; git add -A; ' +
  "(pnpm exec biome check --write --colors=off --max-diagnostics=40 . || true); " +
  "if [ -f contracts/foundry.toml ]; then (cd contracts && forge fmt src test script 2>&1 || true); fi; if [ -f engine/rust/Cargo.toml ]; then (cd engine/rust && cargo fmt 2>&1 || true); fi; " +
  "node engine/vectors/extract.mjs; git add -N .; " +
  'git diff --stat | tail -1; echo "PATCH:$(git diff --binary | gzip -9 | base64 -w0)"';
while (argv.length) {
  const a = argv.shift();
  if (a === "--at") at = argv.shift();
  else if (a === "--lines") lines = Number(argv.shift());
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
for (const [i, text] of pass.entries()) {
  if (!text?.startsWith("@")) continue;
  const [name, ...rest] = text.slice(1).split(" ");
  // Compressed, because Windows only allows about 8,000 characters in a command.
  const script = gzipSync(readFileSync(name, "utf8").replaceAll("\r\n", "\n"), { level: 9 }).toString("base64");
  pass[i] = `F=$(mktemp); echo ${script} | base64 -d | gunzip > $F; bash $F ${rest.join(" ")}; C=$?; rm $F; exit $C`;
}
const payload = Buffer.from(JSON.stringify(pass)).toString("base64url");
const args = [
  "ssh",
  "--service",
  "workbench",
  "--environment",
  "rehearsal",
  "--",
  "node",
  "/opt/run.mjs",
  "--b64",
  payload,
];
mkdirSync(".run/wb", { recursive: true });
const file = `.run/wb/${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}-${process.pid}.log`;
const log = createWriteStream(file);
const child = spawn("railway", args, { shell: process.platform === "win32", stdio: ["ignore", "pipe", "pipe"] });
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
