// The whole of Kireal on one computer, from the code of this checkout: Postgres, a private chain, the API, the indexer,
// the reporter, the website, and the commands of `ops`. It's for trying a change from end to end before anything is
// deployed. It starts from nothing, runs what it's told to, and puts everything away again. Only the workbench has what
// it needs:
//   node scripts/wb.mjs --dirty "node scripts/system.mjs [options] '<command>' ['<command>' ...]"
//     ops <command> [arguments]   a command of `ops`, such as: ops acceptance web:W5 reports:R1
//     anything else               a shell command in the root of the copy that runs. WEB_URL, API_URL, RPC_URL,
//                                 ANVIL_URL and DATABASE_URL say where everything is. Files for later belong into
//                                 DATA_DIR. scripts/try-restore.mjs shows how to stop and start a service
//   --no-site      leaves out the website, which takes the longest to build
//   --set <name>=<value>   changes a variable of the website, such as NEXT_PUBLIC_APP_ENV=production
//   --out <name>   keeps DATA_DIR and the logs in /work/out/<name>, until the next system with this name. To bring them
//                  here: node scripts/wb.mjs get out/<name> <folder>
// The commands run one after another, all of them, and the last lines say which ones failed.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, request } from "node:http";
import { createServer as createSocket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { getContractAddress } from "viem";
import { english, generateMnemonic, generatePrivateKey, privateKeyToAddress } from "viem/accounts";
import { infraAddress } from "../services/ops/src/lib/infra.ts";
import { readLine } from "./log-line.mjs";
import { startPostgres } from "./test-postgres.mjs";
import { siteVariablesOf, variablesOf } from "./variables.mjs";

const CHECKOUT = fileURLToPath(new URL("..", import.meta.url));
const WORK = "/work";
const PLACES = [1, 2];
/** What a system takes at most, while its website is built or tested. The workbench has 8 GB for everybody. */
const NEEDS_BYTES = 3 * 2 ** 30;
/** Every process that belongs to a system inherits this variable, so that none of them is left behind. */
const MARK = "KIREAL_SYSTEM";

const args = process.argv.slice(2);
const commands = [];
const siteChanges = {};
let hasSite = true;
let out = "";
while (args.length > 0) {
  const arg = args.shift();
  if (arg === "--no-site") hasSite = false;
  else if (arg === "--out") out = args.shift() ?? "";
  else if (arg === "--set") {
    const [, name, value] = /^(NEXT_PUBLIC_\w+)=(.*)$/.exec(args.shift() ?? "") ?? [];
    if (!name) throw new Error("--set needs a public variable of the website, as in NEXT_PUBLIC_APP_ENV=production");
    siteChanges[name] = value;
  } else commands.push(arg);
}
if (commands.length === 0 || commands.some((command) => command.startsWith("--")) || !/^[\w-]*$/.test(out)) {
  console.error(
    "Usage: node scripts/system.mjs [--no-site] [--set <name>=<value>] [--out <name>] '<command>' ['<command>' ...]",
  );
  process.exit(64);
}
if (!existsSync("/opt/run.mjs")) throw new Error("This only runs on the workbench (docs/11 section 3)");

const started = Date.now();
const say = (text) => console.log(`${((Date.now() - started) / 1_000).toFixed(0).padStart(4)} s  ${text}`);
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

const place = await takePlace();
await waitForMemory();
process.env[MARK] = String(place);
const folder = join(WORK, `system-${place}`);
const repo = join(folder, "repo");
const keep = out ? join(WORK, "out", out) : join(folder, "out");
const logs = join(keep, "logs");
const data = join(keep, "data");
const engine = join(folder, "kireal_engine");

/** Every place has its own ports. The autopilot that a suite starts listens 19 above \`ops\`. */
const portOf = Object.fromEntries(
  ["web", "api", "rpc", "apiBehindEdge", "anvil", "faults", "indexer", "reporter", "ops"].map((name, i) => [
    name,
    21_000 + 100 * place + i,
  ]),
);
const urlOf = (name) => `http://localhost:${portOf[name]}`;

/** These keys only exist in the memory of these processes, and their chain ends with them. */
const keys = {
  DEPLOYER_PRIVATE_KEY: generatePrivateKey(),
  TEST_INFRA_PRIVATE_KEY: generatePrivateKey(),
  TEST_MNEMONIC: generateMnemonic(english),
};
const treasury = privateKeyToAddress(keys.DEPLOYER_PRIVATE_KEY);
const testInfra = privateKeyToAddress(keys.TEST_INFRA_PRIVATE_KEY);
const [math, locks, reports] = [0n, 1n, 2n].map((nonce) => getContractAddress({ from: treasury, nonce }).toLowerCase());
const own = {
  APP_COMMIT: "0".repeat(40),
  RPC_URLS_A: `${urlOf("faults")}/a,${urlOf("faults")}/spare`,
  RPC_URLS_B: `${urlOf("faults")}/b`,
  ANVIL_URL: urlOf("anvil"),
  UNISWAP_V3_FACTORY: infraAddress(testInfra, "v3Factory"),
  UNISWAP_V3_QUOTER: infraAddress(testInfra, "v3Quoter"),
  UNISWAP_V4_POOL_MANAGER: infraAddress(testInfra, "poolManager"),
  UNISWAP_V4_STATE_VIEW: infraAddress(testInfra, "stateView"),
  UNISWAP_V4_QUOTER: infraAddress(testInfra, "v4Quoter"),
  UNISWAP_MULTICALL: infraAddress(testInfra, "multicall"),
  WETH_ADDRESS: infraAddress(testInfra, "weth"),
  USDG_ADDRESS: infraAddress(testInfra, "usdg"),
  MATH_ADDRESS: math,
  LOCKS_ADDRESS: locks,
  REPORTS_ADDRESS: reports,
  PUBLIC_API_URL: urlOf("api"),
  PEER_API_URL: urlOf("api"),
  WEB_ORIGIN: urlOf("web"),
  WEB_URL: urlOf("web"),
  INTERNAL_HMAC_SECRET: randomBytes(32).toString("hex"),
  PREVIEW_SECRET: randomBytes(32).toString("hex"),
  NEXT_PUBLIC_SITE_URL: urlOf("web"),
  NEXT_PUBLIC_API_URL: urlOf("api"),
  NEXT_PUBLIC_RPC_URL: urlOf("rpc"),
  NEXT_PUBLIC_MATH_ADDRESS: math,
  NEXT_PUBLIC_LOCKS_ADDRESS: locks,
  NEXT_PUBLIC_REPORTS_ADDRESS: reports,
};
/** The variables of the rehearsal, with this system's own values wherever they would lead out of it. */
function withOwn(variables) {
  const values = Object.fromEntries(Object.entries(variables).map(([name, value]) => [name, own[name] ?? value]));
  const foreign = Object.keys(values).filter((name) => values[name] === null || /railway|vercel/.test(values[name]));
  if (foreign.length > 0) throw new Error(`scripts/system.mjs needs a value for ${foreign.join(", ")}`);
  return values;
}

/** Waits for a place. It's a port that this process holds, so it's free again however the process ends. */
async function takePlace() {
  for (let waited = false; ; waited = true) {
    for (const number of PLACES) {
      const server = createSocket().unref();
      const isMine = await new Promise((done) => {
        server.once("error", () => done(false));
        server.listen(21_000 + 100 * number + 99, "127.0.0.1", () => done(true));
      });
      if (isMine) return number;
    }
    if (!waited) console.log(`Waiting, because ${PLACES.length} other systems run`);
    await pause(2_000);
  }
}

/** Other jobs run on the workbench too. Without room for this system, the kernel would end one of them. */
async function waitForMemory() {
  const read = (name) => readFileSync(`/sys/fs/cgroup/memory.${name}`, "utf8").trim();
  const free = () => {
    // The system gives this back when somebody needs it: files that were read a while ago.
    const [, files] = /^inactive_file (\d+)$/m.exec(read("stat")) ?? [];
    return Number(read("max")) - Number(read("current")) + Number(files);
  };
  for (let waited = false; free() < NEEDS_BYTES; waited = true) {
    if (!waited) console.log("Waiting, because other jobs use the memory");
    await pause(2_000);
  }
}

/** Ends whatever carries the mark of this place, also what an earlier system has left behind. */
function endAll() {
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name) && Number(name) !== process.pid)) {
    try {
      const names = readFileSync(`/proc/${pid}/environ`, "latin1").split("\0");
      if (names.includes(`${MARK}=${place}`)) process.kill(Number(pid), "SIGKILL");
    } catch {
      // It has ended in the meantime.
    }
  }
}

/** Runs a program until it ends, and gives back its code. Its output goes to a log, and line by line to `onLine`. */
function run(name, program, programArgs, { cwd = repo, env = {}, onLine } = {}) {
  const log = createWriteStream(join(logs, `${name}.log`), { flags: "a" });
  const child = spawn(program, programArgs, {
    cwd,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const stream of [child.stdout, child.stderr]) {
    stream.pipe(log, { end: false });
    if (onLine) createInterface({ input: stream }).on("line", onLine);
  }
  return new Promise((done) => {
    child.once("error", (error) => done(error.message));
    child.once("close", (code, signal) => log.end(() => done(signal ?? code)));
  });
}
/** The same for what has to work. */
async function must(name, program, programArgs, options) {
  const code = await run(name, program, programArgs, options);
  if (code !== 0) throw new Error(`${name} ended with ${code}:\n${tail(name, 40)}`);
}
const tail = (name, lines) =>
  readFileSync(join(logs, `${name}.log`), "utf8")
    .trimEnd()
    .split("\n")
    .slice(-lines)
    .map((line) => readLine(line).text)
    .join("\n");

let isEnding = false;
const services = new Map();
/** Keeps a service running, as Railway does: it starts again whenever it ends, unless somebody has stopped it. */
function serve(name, file, env, cwd = repo) {
  const log = createWriteStream(join(logs, `${name}.log`), { flags: "a" });
  let child;
  let isStopped = false;
  const start = () => {
    isStopped = false;
    child = spawn(process.execPath, ["--enable-source-maps", ...file], {
      cwd,
      env: { ...process.env, NODE_ENV: "production", ...env },
      stdio: ["ignore", log, log],
    });
    child.once("exit", (code, signal) => {
      if (isEnding || isStopped) return;
      say(`${name} ended with ${signal ?? code}, and starts again`);
      setTimeout(() => {
        if (!isStopped) start();
      }, 1_000);
    });
  };
  const kill = () => child.kill("SIGKILL");
  /** Railway asks a service to end, and only ends it itself if nothing happens. */
  const stop = async () => {
    isStopped = true;
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    const force = setTimeout(kill, 30_000);
    await once(child, "exit");
    clearTimeout(force);
  };
  services.set(name, { start, stop, kill });
  log.once("open", start);
}
/** Waits until an address answers, and until the answer is the right one. */
async function ready(name, url, isRight = ({ ok }) => ok) {
  for (const end = Date.now() + 60_000; Date.now() < end; await pause(250)) {
    const isReady = await fetch(url, { signal: AbortSignal.timeout(5_000) })
      .then(isRight)
      .catch(() => false);
    if (isReady) return;
  }
  throw new Error(`${name} isn't ready after a minute:\n${tail(name, 30)}`);
}

/**
 * What Railway's proxy does for the API: it says who is asking, whatever the visitor has sent. The website's server is
 * somebody else than its visitors there, so it carries a mark here.
 */
function startEdge() {
  // The API promises to keep a connection for 65 seconds, and this passes the promise on.
  const server = createServer({ keepAliveTimeout: 70_000 }, (incoming, outgoing) => {
    const { [FROM_SITE]: isSite, ...given } = incoming.headers;
    const headers = { ...given, "x-real-ip": isSite ? "192.0.2.1" : incoming.socket.remoteAddress };
    const { method, url: path } = incoming;
    const onward = request({ host: "127.0.0.1", port: portOf.apiBehindEdge, method, path, headers }, (answer) => {
      outgoing.writeHead(answer.statusCode, answer.headers);
      answer.pipe(outgoing);
    });
    onward.on("error", () => {
      if (!outgoing.headersSent) outgoing.writeHead(502);
      outgoing.end();
    });
    incoming.pipe(onward);
  });
  server.listen(portOf.api, "::");
}
const FROM_SITE = "x-from-site";
/** Runs before the website's server and marks what it asks for. */
const MARK_REQUESTS = `data:text/javascript,${encodeURIComponent(
  `const plain=fetch;globalThis.fetch=(url,init)=>plain(url,{...init,headers:{...init?.headers,"${FROM_SITE}":"1"}})`,
)}`;

const siteVariables = () => ({ ...withOwn(siteVariablesOf("rehearsal")), ...siteChanges });

/** A copy of its own, because building writes into the folder, and other jobs use the same checkout. */
async function copyCheckout() {
  await must("copy", "cp", ["-al", `${CHECKOUT}/.`, repo], { cwd: folder });
  // A copy for one test only has a link to its packages, and Next.js doesn't follow links out of its folder.
  const isLink = await run("copy", "test", ["-L", "node_modules"]);
  if (isLink === 0)
    await must("copy", "sh", ["-c", 'P=$(readlink -f node_modules) && rm node_modules && cp -al "$P" .']);
  // Files with two names must not be written to, so everything that a build makes is made again.
  const built = [
    "contracts/{out,cache,broadcast,deps,test/artifacts}",
    "services/*/dist",
    "apps/web/{.next,next-env.d.ts}",
  ];
  await must("copy", "bash", ["-c", `rm -rf ${built.join(" ")}`]);
}
/** The same command that the image of a service uses. */
async function bundle(service) {
  const cwd = join(repo, "services", service);
  const { scripts } = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
  await must(`build-${service}`, "sh", ["-c", scripts.build], { cwd });
}
async function buildContracts() {
  await must("build-contracts", "node", ["contracts/script/collect-artifacts.mjs"]);
  await must("build-contracts", "forge", ["build", "--offline"], { cwd: join(repo, "contracts") });
}
async function buildSite() {
  const env = {
    ...siteVariables(),
    NEXT_TELEMETRY_DISABLED: "1",
    // Next.js starts as many workers as this, less one. The host has many more cores than this container may use.
    CIRCLE_NODE_TOTAL: "5",
  };
  await must("build-site", join(repo, "node_modules/.bin/next"), ["build"], { cwd: join(repo, "apps/web"), env });
}

/** The second engine that this commit names, or the same one with a mistake in it, which the suite "faults" needs. */
async function fetchEngine() {
  const { sha256 } = JSON.parse(readFileSync(join(repo, "engine/release.json"), "utf8")).engine;
  const kept = join(WORK, "engine", sha256);
  if (!existsSync(kept)) {
    mkdirSync(join(WORK, "engine"), { recursive: true });
    await must("engine", "node", ["services/reporter/fetch-engine.mjs", "engine/release.json", `${kept}.${place}`]);
    renameSync(`${kept}.${place}`, kept);
  }
  copyFileSync(kept, engine);
}
let wrongEngine;
async function buildWrongEngine() {
  let packed = "";
  const onLine = (line) => (packed ||= /^WRONG-ENGINE:(\S+)/.exec(line)?.[1] ?? "");
  await must("wrong-engine", "bash", ["scripts/wrong-engine.sh"], { onLine });
  wrongEngine = gunzipSync(Buffer.from(packed, "base64"));
}
/**
 * What scripts/ops.mjs does in the reporter's container when the suite "faults" asks for it, and what the owner does with
 * a service in Railway: "stop-api", "start-api".
 */
async function lendAHand(hand) {
  const [, what, name] = /^(stop|start)-(api|indexer|reporter)$/.exec(hand) ?? [];
  if (what === "stop") await services.get(name).stop();
  else if (what === "start") {
    services.get(name).start();
    await ready(name, `${urlOf(name)}/readyz`);
  } else if (hand === "change-engine") {
    writeFileSync(`${engine}.next`, wrongEngine, { mode: 0o755 });
    renameSync(engine, `${engine}.right`);
    renameSync(`${engine}.next`, engine);
  } else if (hand === "restore-engine") renameSync(`${engine}.right`, engine);
  else if (hand === "kill-reporter") services.get("reporter").kill("SIGKILL");
  else throw new Error(`Nobody knows how to do "${hand}"`);
  writeFileSync(join(data, `hand-${hand}`), "");
  say(`Done by hand: ${hand}`);
}

/** A command of `ops`, with everything that its container has. */
function ops(line, onLine) {
  const env = {
    ...withOwn(variablesOf("rehearsal", "ops", own.APP_COMMIT)),
    ...keys,
    PORT: String(portOf.ops),
    CONTRACTS_DIR: join(repo, "contracts"),
    DATA_DIR: data,
    BACKUP_DIR: join(data, "backups"),
    NODE_ENV: "production",
  };
  // Through a shell, so that an argument can have quotes.
  const program = `exec node --enable-source-maps services/ops/dist/main.js ${line}`;
  return run("ops", "bash", ["-c", program], { env, onLine });
}
async function mustOps(line) {
  const code = await ops(line);
  if (code !== 0) throw new Error(`ops ${line} ended with ${code}:\n${tail("ops", 30)}`);
  say(`ops ${line}`);
}

/** Changes how the private chain makes its blocks. */
async function control(method, value) {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: [value] });
  const answer = await fetch(urlOf("anvil"), { method: "POST", headers: { "content-type": "application/json" }, body });
  const { error } = await answer.json();
  if (error) throw new Error(`The private chain refuses ${method}: ${error.message}`);
}

async function startEverything() {
  await copyCheckout();
  say("the checkout is copied");
  const built = Promise.all(["api", "indexer", "reporter", "ops"].map(bundle));
  const site = hasSite ? buildSite().then(() => say("the website is built")) : null;
  const wrong = commands.some((command) => /^ops .*faults/.test(command)) ? buildWrongEngine() : null;
  const contracts = buildContracts();
  const program = fetchEngine();
  // Whatever fails first is reported. The others are waited for below.
  for (const work of [built, site, wrong, contracts, program]) work?.catch(() => undefined);

  serve("chain", ["services/chain/fault-proxy.mjs"], {
    ...withOwn(variablesOf("rehearsal", "chain", own.APP_COMMIT)),
    PORT: String(portOf.rpc),
    ANVIL_PORT: String(portOf.anvil),
    FAULT_PORT: String(portOf.faults),
    STATE_FILE: join(folder, "state.json"),
  });
  postgres = await startPostgres();
  own.DATABASE_URL = postgres.url;
  await built;
  const variables = (service, more) => ({
    ...withOwn(variablesOf("rehearsal", service, own.APP_COMMIT)),
    PORT: String(portOf[service]),
    ...more,
  });
  const api = variables("api", { PORT: String(portOf.apiBehindEdge) });
  await must("migrate", process.execPath, ["services/api/dist/migrate.js"], { env: api });
  startEdge();
  await program;
  serve("api", ["services/api/dist/main.js"], api);
  serve("indexer", ["services/indexer/dist/main.js"], variables("indexer"));
  serve(
    "reporter",
    ["services/reporter/dist/main.js"],
    variables("reporter", { ENGINE_PROGRAM: engine, ENGINE_VECTORS: join(repo, "engine/vectors") }),
  );
  await Promise.all([ready("chain", `${urlOf("rpc")}/healthz`), contracts]);
  // Nobody has to wait for the blocks of the beginning.
  await control("evm_setAutomine", true);
  await mustOps("rehearsal-reset");
  await mustOps("rehearsal-fund 100");
  await mustOps("contracts-deploy");
  await mustOps("infra-deploy");
  await control("evm_setIntervalMining", 1);
  await Promise.all(["api", "indexer", "reporter"].map((name) => ready(name, `${urlOf(name)}/readyz`)));
  // The API looks for the contracts every 15 seconds, and a page that hears that there are none asks again after 30.
  await ready("api", `${urlOf("api")}/v1/config`, async (answer) => (await answer.json()).contractsReady);
  await wrong;
  if (site) {
    await site;
    serve(
      "site",
      [join(repo, "node_modules/next/dist/bin/next"), "start", "-p", String(portOf.web)],
      {
        ...siteVariables(),
        PREVIEW_SECRET: own.PREVIEW_SECRET,
        NODE_OPTIONS: `--import=${MARK_REQUESTS}`,
      },
      join(repo, "apps/web"),
    );
    await ready("site", `${urlOf("web")}/robots.txt`);
  }
  say("everything runs");
}

/** Runs one of the commands, and says whether it passed. */
async function runCommand(command) {
  const [, line] = /^ops\s+(.+)$/.exec(command) ?? [];
  const show = (text) => {
    if (text.trim() === "") return;
    const read = readLine(text);
    console.log(read.text);
    // Without an answer, whoever has asked gives up after a while.
    if (read.entry?.msg === "needs a hand") lendAHand(read.entry.hand).catch(({ message }) => say(message));
  };
  const env = {
    WEB_URL: urlOf("web"),
    API_URL: urlOf("api"),
    RPC_URL: urlOf("rpc"),
    ANVIL_URL: urlOf("anvil"),
    DATABASE_URL: own.DATABASE_URL,
    MATH_ADDRESS: math,
    LOCKS_ADDRESS: locks,
    REPORTS_ADDRESS: reports,
    DATA_DIR: data,
  };
  const code = line ? await ops(line, show) : await run("shell", "bash", ["-c", command], { env, onLine: show });
  say(`${code === 0 ? "passed" : `FAILED (${code})`}: ${command}`);
  return code === 0;
}

/** Warnings and errors in the logs of the services. */
function troubles() {
  for (const name of services.keys()) {
    const lines = readFileSync(join(logs, `${name}.log`), "utf8").split("\n");
    const bad = lines.filter((line) => /"level":"(warn|error|fatal)"|^\s*(⨯|Error|TypeError)/.test(line));
    if (bad.length > 0) console.log(`--- ${name}: ${bad.length} warnings and errors, the last ones are:`);
    for (const line of bad.slice(-8)) console.log(readLine(line).text.slice(0, 500));
  }
}

let postgres;
async function putAway() {
  isEnding = true;
  await postgres?.stop();
  endAll();
  rmSync(folder, { recursive: true, force: true });
}
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => void putAway().finally(() => process.exit(130)));

endAll();
for (const path of [folder, keep]) rmSync(path, { recursive: true, force: true });
for (const path of [repo, logs, data]) mkdirSync(path, { recursive: true });
const failed = [];
try {
  await startEverything();
  for (const command of commands) if (!(await runCommand(command))) failed.push(command);
} catch (error) {
  failed.push("the start");
  console.error(error instanceof Error ? error.message : error);
}
if (failed.length > 0) troubles();
await putAway();
say(failed.length > 0 ? `FAILED: ${failed.join(" | ")}` : `all ${commands.length} commands passed`);
process.exit(failed.length > 0 ? 1 : 0);
