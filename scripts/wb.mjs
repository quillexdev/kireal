// Runs checks on the workbench from this computer. Nothing runs here except the SSH connection.
//   node scripts/wb.mjs "<command>" ["<command>" ...]       on HEAD, all at the same time
//   node scripts/wb.mjs --at <ref> "<command>" ...
//   node scripts/wb.mjs --detach "<command>" ...            prints JOB:<id>
//   node scripts/wb.mjs status <job> | log <job> [lines] [n] | list | stop <job>
// The full output goes to .run/wb/. The last lines and EXIT:<code> are printed.
import { execFileSync, spawn } from "node:child_process";
import { createWriteStream, mkdirSync, readFileSync } from "node:fs";

const argv = process.argv.slice(2);
let at = "", lines = 60;
const pass = [];
while (argv.length) {
  const a = argv.shift();
  if (a === "--at") at = argv.shift();
  else if (a === "--lines") lines = Number(argv.shift());
  else { pass.push(a); if (!a.startsWith("--")) { pass.push(...argv.splice(0)); } else if (a === "--timeout") pass.push(argv.shift()); }
}
const query = ["status", "log", "list", "stop"].includes(pass[0]);
if (!query) {
  const head = execFileSync("git", ["rev-parse", at || "HEAD"], { encoding: "utf8" }).trim();
  if (!at) {
    const pushed = execFileSync("git", ["branch", "-r", "--contains", head], { encoding: "utf8" }).trim();
    if (!pushed) { console.error("HEAD isn't pushed yet."); process.exit(2); }
  }
  const i = pass.findIndex((x, n) => !x.startsWith("--") && pass[n - 1] !== "--timeout");
  pass.splice(i, 0, head);
}
const payload = Buffer.from(JSON.stringify(pass)).toString("base64url");
const args = ["ssh", "--service", "workbench", "--environment", "rehearsal", "--", "node", "/opt/run.mjs", "--b64", payload];
mkdirSync(".run/wb", { recursive: true });
const file = `.run/wb/${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}-${process.pid}.log`;
const log = createWriteStream(file);
const child = spawn("railway", args, { shell: process.platform === "win32", stdio: ["ignore", "pipe", "pipe"] });
child.stdout.pipe(log, { end: false });
child.stderr.pipe(log, { end: false });
child.on("close", () => {
  log.end(() => {
    const text = readFileSync(file, "utf8").replace(/\r/g, "").trimEnd();
    const all = text.split("\n");
    const code = /^EXIT:(\d+)$/.exec(all.at(-1) ?? "");
    if (all.length > lines) console.log(`... ${all.length - lines} earlier lines in ${file}`);
    console.log(all.slice(-lines).join("\n"));
    if (!code) { console.log("No EXIT line: the connection was lost before the command ended."); process.exit(255); }
    process.exit(Number(code[1]) > 255 ? 1 : Number(code[1]));
  });
});
