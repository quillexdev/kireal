// Runs a command in the `ops` container and follows it until it ends, also if the connection breaks in the meantime.
//   node scripts/ops.mjs <environment> <command> [arguments]          such as: rehearsal acceptance all
//   node scripts/ops.mjs <environment> --follow <run>                 goes on with a run that was started before
//   node scripts/ops.mjs <environment> --get <folder in /data> <here>   brings files here, such as pictures
// The command runs by itself there. Its output stays on the volume, in /data/runs, and a copy of it goes to .run/ops/.
// The suite "faults" sometimes asks for somebody who can reach into the reporter's container. That's done here too.
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

const [environment, ...args] = process.argv.slice(2);
if (!["rehearsal", "staging", "production"].includes(environment) || args.length === 0) {
  console.error("Usage: node scripts/ops.mjs <rehearsal|staging|production> <command> [arguments]");
  process.exit(64);
}
const pause = (ms) => new Promise((next) => setTimeout(next, ms));
const quoted = (text) => `'${text.replaceAll("'", "'\\''")}'`;

/** Runs a script in a container, and returns what it prints. The script goes through the connection's input. */
function shell(service, script) {
  const { status, stdout, stderr } = spawnSync(
    "railway",
    ["ssh", "--service", service, "--environment", environment, "--", "sh", "-s"],
    { input: script, encoding: "utf8", maxBuffer: 1 << 30, shell: process.platform === "win32" },
  );
  return { ok: status === 0, output: stdout.replaceAll("\r", ""), trouble: `${stderr}`.trim() };
}
/** The same, but tries again if Railway doesn't answer. */
async function insist(service, script, tries = 5) {
  for (let left = tries; ; left--) {
    const { ok, output, trouble } = shell(service, script);
    if (ok) return output;
    if (left <= 1) throw new Error(`The container of ${service} didn't do it: ${trouble || output}`);
    await pause(10_000);
  }
}

if (args[0] === "--get") {
  const [, from, to] = args;
  const output = await insist("ops", `cd /data/${quoted(from)} && tar -cz . | base64 -w0\n`);
  mkdirSync(to, { recursive: true });
  const { status } = spawnSync("tar", ["-xzf", "-"], { cwd: to, input: Buffer.from(output.trim(), "base64") });
  console.log(status === 0 ? `${from} is in ${to}` : "The files can't be unpacked");
  process.exit(status);
}

mkdirSync(".run/ops", { recursive: true });
let run = args[1];
if (args[0] !== "--follow") {
  run = `${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}-${args.join("-").replace(/[^\w-]+/g, "-")}`.slice(
    0,
    80,
  );
  if (needsHands()) buildWrongEngine();
  const file = `/data/runs/${run}`;
  await insist(
    "ops",
    `mkdir -p /data/runs
setsid sh -c 'sh /app/run.sh "$@" > ${file}.log 2>&1; echo $? > ${file}.exit' run ${args.map(quoted).join(" ")} < /dev/null > /dev/null 2>&1 &
`,
    1,
  );
  console.log(`RUN:${run}`);
}
process.exit(await follow(run));

/** Prints what the run writes until it ends, and returns its exit code. */
async function follow(run) {
  const here = `.run/ops/${run}.log`;
  writeFileSync(here, "");
  let offset = 0;
  let rest = "";
  for (let failures = 0; ; ) {
    // The exit code first. If there is one, the output is complete.
    const { ok, output, trouble } = shell(
      "ops",
      `cd /data/runs && E=$(cat ${run}.exit 2>/dev/null); tail -c +${offset + 1} ${run}.log | gzip | base64 -w0; echo; echo "EXIT:$E"\n`,
    );
    const [, packed, code] = /^([\w+/=]*)\nEXIT:(\d*)\s*$/m.exec(output) ?? [];
    if (!ok || packed === undefined) {
      if (++failures > 60) throw new Error(`Lost the run: ${trouble || output}. Go on with --follow ${run}`);
      await pause(15_000);
      continue;
    }
    failures = 0;
    const news = gunzipSync(Buffer.from(packed, "base64"));
    appendFileSync(here, news);
    offset += news.length;
    // A character can be cut in two at the end of the news, but never at the end of a line.
    const end = news.lastIndexOf(10) + 1;
    const lines = (rest + news.subarray(0, end).toString("utf8")).split("\n");
    rest = end === news.length ? "" : news.subarray(end).toString("utf8");
    for (const line of lines) await show(line);
    if (code !== "") return Number(code);
    await pause(needsHands() ? 4_000 : 15_000);
  }
}

async function show(line) {
  if (line.trim() === "") return;
  let entry;
  try {
    entry = JSON.parse(line);
  } catch {
    return console.log(line.slice(0, 600));
  }
  const { time = "", level, service, env, commit, msg, err, ...facts } = entry;
  const why = (error) => (error ? `${error.message}${error.cause ? ` <- ${why(error.cause)}` : ""}` : "");
  const more = Object.keys(facts).length > 0 ? JSON.stringify(facts).slice(0, 1_500) : "";
  console.log([String(time).slice(11, 19), level, msg, why(err).slice(0, 900), more].filter(Boolean).join(" "));
  if (msg === "needs a hand") await lendAHand(facts.hand);
}

/** Whether the command is one that asks for help. */
function needsHands() {
  return environment === "rehearsal" && (args[1] ?? "").includes("faults");
}

/** The second engine with one rounding changed, for F1. It's built where the real one is built. */
function buildWrongEngine() {
  console.log("Building an engine with one wrong rounding on the workbench");
  const { status, stdout } = spawnSync(
    process.execPath,
    ["scripts/wb.mjs", "--lines", "4", "@scripts/wrong-engine.sh"],
    {
      encoding: "utf8",
    },
  );
  const newest = readdirSync(".run/wb")
    .map((name) => join(".run/wb", name))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
    .find((file) => readFileSync(file, "utf8").includes("WRONG-ENGINE:"));
  const [, packed] = (newest && /WRONG-ENGINE:([\w+/=]+)/.exec(readFileSync(newest, "utf8"))) ?? [];
  if (status !== 0 || !packed) throw new Error(`The wrong engine couldn't be built:\n${stdout}`);
  rmSync(newest);
  writeFileSync(".run/wrong-engine.b64", packed);
}

async function lendAHand(hand) {
  const [program, original] = ["/app/engine/kireal_engine", "/app/engine/original"];
  if (hand === "change-engine") {
    const packed = readFileSync(".run/wrong-engine.b64", "utf8");
    await insist(
      "reporter",
      `set -e
[ -e ${original} ] || cp -p ${program} ${original}
base64 -d > ${program}.next <<'DATA'
${packed.replace(/.{1,76}/g, "$&\n")}DATA
gunzip -c ${program}.next > ${program}.wrong
chmod 755 ${program}.wrong
mv -f ${program}.wrong ${program}
rm ${program}.next
`,
    );
  } else if (hand === "restore-engine") {
    const { engine } = JSON.parse(readFileSync("engine/release.json", "utf8"));
    const output = await insist("reporter", `mv -f ${original} ${program} 2>/dev/null; sha256sum ${program}\n`);
    if (!output.includes(engine.sha256)) throw new Error("The reporter doesn't have the right engine. Deploy it again");
  } else if (hand === "kill-reporter") {
    // The first process of a container ignores a kill from inside. Through its debugger it ends by itself, but at once
    // and without closing anything, as if somebody had pulled the plug. The connection ends with it.
    shell(
      "reporter",
      `node --input-type=module - <<'SCRIPT'
process.kill(1, "SIGUSR1");
for (let left = 50; left > 0; left--) {
  await new Promise((next) => setTimeout(next, 100));
  const targets = await fetch("http://127.0.0.1:9229/json/list").then((answer) => answer.json(), () => []);
  if (targets.length === 0) continue;
  const socket = new WebSocket(targets[0].webSocketDebuggerUrl);
  await new Promise((open) => socket.addEventListener("open", open));
  const params = { expression: "process.reallyExit(137)" };
  socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params }));
  break;
}
SCRIPT
`,
    );
  } else throw new Error(`Nobody knows how to do "${hand}"`);
  await insist("ops", `touch /data/hand-${hand}\n`);
  console.log(`Done by hand: ${hand}`);
}
