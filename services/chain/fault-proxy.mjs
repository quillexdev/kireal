// The private chain of the rehearsal environment: anvil, a restricted public door, and a proxy that misbehaves on
// request. It uses nothing but Node.js.
//   ANVIL_PORT (8545)   anvil itself. Only reachable inside Railway's private network, because it can change anything
//   PORT       (8080)   the public RPC for browsers. It only reads, and sends what somebody has signed
//   FAULT_PORT (8546)   /<channel>: the same RPC with faults that a test sets with PUT /control/<channel> (docs/11
//                       section 2)
//   CHAIN_ID  (46630)   the ID that the chain gives itself
//   STATE_FILE (/data/state.json)   where anvil keeps the chain. The words of its account are in the same folder
import { spawn } from "node:child_process";
import { createHash, randomInt } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const MAX_BODY = 8 * 1024 * 1024;
const MAX_PORT = 65_535;
/** The real network. Whatever is signed for a chain with its ID counts there, too. */
const MAINNET_ID = 4663;

/** Reads the variables above. It throws if one of them is wrong, because that would only show up in other services. */
export function readSettings(env) {
  const wrong = [];
  const wholeNumber = (name, usual, most) => {
    const text = env[name] ?? usual;
    const value = /^\d{1,15}$/.test(text) ? Number(text) : 0;
    if (value < 1 || value > most) wrong.push(`${name} has to be a whole number from 1 to ${most}`);
    return value;
  };
  const ports = {
    anvilPort: wholeNumber("ANVIL_PORT", "8545", MAX_PORT),
    publicPort: wholeNumber("PORT", "8080", MAX_PORT),
    faultPort: wholeNumber("FAULT_PORT", "8546", MAX_PORT),
  };
  const chainId = wholeNumber("CHAIN_ID", "46630", 999_999_999_999_999);
  if (wrong.length === 0 && new Set(Object.values(ports)).size < 3)
    wrong.push("ANVIL_PORT, PORT and FAULT_PORT have to be three different ports");
  if (chainId === MAINNET_ID) wrong.push("CHAIN_ID is the ID of the real network");
  if (wrong.length > 0) throw new Error(wrong.join(". "));
  return { ...ports, chainId, stateFile: env.STATE_FILE ?? "/data/state.json" };
}

async function readBody(request) {
  const parts = [];
  let size = 0;
  for await (const part of request) {
    size += part.length;
    if (size > MAX_BODY) throw Object.assign(new Error("The request is too large"), { status: 413 });
    parts.push(part);
  }
  return Buffer.concat(parts).toString("utf8");
}
function send(response, status, body, headers = {}) {
  response.writeHead(status, { "content-type": "application/json", ...headers });
  response.end(typeof body === "string" ? body : JSON.stringify(body));
}
const failure = (id, code, message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
const forward = async (body, upstream) => {
  const response = await fetch(upstream, { method: "POST", headers: { "content-type": "application/json" }, body });
  return response.text();
};

/** What the public door lets through. eth_sendRawTransaction is the only one that sends anything, and it's signed. */
const PUBLIC_METHODS = new Set([
  "eth_blobBaseFee",
  "eth_blockNumber",
  "eth_call",
  "eth_chainId",
  "eth_createAccessList",
  "eth_estimateGas",
  "eth_feeHistory",
  "eth_gasPrice",
  "eth_getBalance",
  "eth_getBlockByHash",
  "eth_getBlockByNumber",
  "eth_getBlockReceipts",
  "eth_getBlockTransactionCountByHash",
  "eth_getBlockTransactionCountByNumber",
  "eth_getCode",
  "eth_getLogs",
  "eth_getProof",
  "eth_getStorageAt",
  "eth_getTransactionByBlockHashAndIndex",
  "eth_getTransactionByBlockNumberAndIndex",
  "eth_getTransactionByHash",
  "eth_getTransactionCount",
  "eth_getTransactionReceipt",
  "eth_maxPriorityFeePerGas",
  "eth_sendRawTransaction",
  "eth_syncing",
  "net_version",
  "web3_clientVersion",
]);
export const isPublicMethod = (method) => PUBLIC_METHODS.has(method);

export function publicServer({ upstream }) {
  const cors = {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "86400",
  };
  return createServer(async (request, response) => {
    try {
      if (request.method === "OPTIONS") return send(response, 204, "", cors);
      if (request.method === "GET" && request.url === "/healthz") {
        const text = await forward('{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber","params":[]}', upstream);
        const ok = JSON.parse(text).result !== undefined;
        return send(response, ok ? 200 : 503, { ok });
      }
      if (request.method !== "POST") return send(response, 405, { error: "Send JSON-RPC requests with POST" }, cors);
      const calls = JSON.parse(await readBody(request));
      const all = [calls].flat();
      // Its place and not itself, because a refused call can be null.
      const refused = all.findIndex((call) => !isPublicMethod(call?.method));
      if (refused >= 0) {
        return send(response, 200, failure(all[refused]?.id, -32601, "This method isn't available here"), cors);
      }
      // Exactly what was checked. The original text can name the method twice, and anvil might read the other one.
      send(response, 200, await forward(JSON.stringify(calls), upstream), cors);
    } catch (error) {
      send(response, error.status ?? (error instanceof SyntaxError ? 400 : 502), { error: "The request failed" }, cors);
    }
  });
}

/**
 * What a channel does wrong. All fields are optional:
 *   down: true               every connection is cut
 *   downAfter: 20            works for 20 more requests, then goes down
 *   delayMs: 3000            answers late
 *   errors: { eth_getLogs: { code, message } }          refuses a method
 *   rewrite: [{ method, find, replace }]                changes text in the answers to a method
 *   maxLogRange: 100         refuses eth_getLogs over more blocks, as some providers do
 */
export function faultServer({ upstream }) {
  const channels = new Map();
  return createServer(async (request, response) => {
    const [, first = "", second = ""] = (request.url ?? "/").split("?")[0].split("/");
    try {
      if (first === "control") {
        if (request.method === "PUT") channels.set(second, { ...JSON.parse(await readBody(request)), requests: 0 });
        else if (request.method === "DELETE") channels.delete(second);
        return send(response, 200, Object.fromEntries(channels));
      }
      const fault = channels.get(first) ?? {};
      if (typeof fault.requests === "number") fault.requests++;
      if (fault.down || (typeof fault.downAfter === "number" && fault.requests > fault.downAfter)) {
        return request.socket.destroy();
      }
      const body = await readBody(request);
      const call = JSON.parse(body);
      if (fault.delayMs) await new Promise((done) => setTimeout(done, fault.delayMs));
      const refusal = fault.errors?.[call.method];
      if (refusal) return send(response, 200, failure(call.id, refusal.code, refusal.message));
      if (fault.maxLogRange && call.method === "eth_getLogs") {
        const { fromBlock, toBlock } = call.params[0];
        if (Number(toBlock) - Number(fromBlock) + 1 > fault.maxLogRange) {
          return send(response, 200, failure(call.id, -32602, `The range is limited to ${fault.maxLogRange} blocks`));
        }
      }
      let text = await forward(body, upstream);
      for (const { method, find, replace } of fault.rewrite ?? []) {
        if (method === call.method) text = text.replaceAll(find, replace);
      }
      send(response, 200, text);
    } catch (error) {
      send(response, error.status ?? 502, { error: "The request failed" });
    }
  });
}

/** The first 32 words of BIP-39's English list. A word stands for its place there, so these are the numbers below 32. */
const WORDS = `abandon ability able about above absent absorb abstract absurd abuse access accident account accuse
  achieve acid acoustic acquire across act action actor actress actual adapt add addict address adjust admit adult
  advance`.split(/\s+/);
/**
 * Words for an account that nobody else has the key of. 23 of them are drawn. The last one is a checksum of the others,
 * and about one draw in eight gives a checksum that is among these words.
 */
export function newWords() {
  for (;;) {
    const drawn = Array.from({ length: 23 }, () => randomInt(WORDS.length));
    // A word has 11 bits. Three zeros complete the 256 bits that the checksum is for.
    const bits = `${drawn.map((place) => place.toString(2).padStart(11, "0")).join("")}000`;
    const bytes = Buffer.from(BigInt(`0b${bits}`).toString(16).padStart(64, "0"), "hex");
    const [checksum] = createHash("sha256").update(bytes).digest();
    if (checksum < WORDS.length) return [...drawn, checksum].map((place) => WORDS[place]).join(" ");
  }
}
/** The words of this chain. They're made once and kept, so that the account stays the same after a restart. */
function ownWords(file) {
  if (existsSync(file)) return readFileSync(file, "utf8");
  const words = newWords();
  // Under another name first, so that a crash can't leave half of them.
  writeFileSync(`${file}.new`, words, { mode: 0o600, flush: true });
  renameSync(`${file}.new`, file);
  return words;
}

const log = (level, msg, more) => console.log(JSON.stringify({ level, service: "chain", msg, ...more }));

async function ask(upstream, method, params = []) {
  const { result, error } = JSON.parse(
    await forward(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), upstream),
  );
  if (error) throw new Error(`anvil refuses ${method}: ${error.message}`);
  return result;
}
/** The account of every anvil that isn't given words of its own. Its key is in anvil's documentation. */
const USUAL_ACCOUNT = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266";
const A_MILLION_ETH = `0x${(10n ** 24n).toString(16)}`;
/** Gives this chain's own account its funds, and takes away what an older state has left in the usual one. */
async function moveFunds(upstream) {
  const [account] = await ask(upstream, "eth_accounts");
  await ask(upstream, "anvil_setBalance", [account, A_MILLION_ETH]);
  await ask(upstream, "anvil_setBalance", [USUAL_ACCOUNT, "0x0"]);
}

async function run() {
  const { anvilPort, publicPort, faultPort, chainId, stateFile } = readSettings(process.env);
  const args = [
    ["--host", "::"],
    ["--port", String(anvilPort)],
    ["--chain-id", String(chainId)],
    ["--block-time", "1"],
    // The newest rules that Robinhood Chain and Uniswap v4 both know.
    ["--hardfork", "prague"],
    // Quotes that cross thousands of ticks need more gas than a block on Ethereum has.
    ["--gas-limit", "1000000000"],
    ["--accounts", "1"],
    ["--balance", "1000000"],
    ["--mnemonic", ownWords(join(dirname(stateFile), "mnemonic"))],
    ["--state", stateFile],
    ["--state-interval", "60"],
    ["--allow-origin", "*"],
    ["--quiet"],
  ].flat();
  const anvil = spawn("anvil", args, { stdio: ["ignore", "inherit", "inherit"] });
  anvil.on("exit", (code) => {
    log("info", "anvil ended", { code });
    process.exit(code ?? 1);
  });
  // Only its code, because the error itself also has the arguments, and the words are one of them.
  anvil.on("error", ({ code }) => {
    log("error", "anvil can't be started", { code });
    process.exit(1);
  });
  // anvil writes its state before it ends. This process ends with it, and never leaves it behind.
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => anvil.kill("SIGINT"));
  process.on("exit", () => anvil.kill("SIGINT"));

  const upstream = `http://127.0.0.1:${anvilPort}`;
  while (!(await ask(upstream, "eth_chainId").catch(() => null))) await pause(100);
  // The public door only opens when nobody else can pay with this chain's funds any more.
  await moveFunds(upstream);
  publicServer({ upstream }).listen(publicPort, "::");
  faultServer({ upstream }).listen(faultPort, "::");
  log("info", "listening");
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  run().catch((error) => {
    log("error", error.message);
    process.exit(1);
  });
}
