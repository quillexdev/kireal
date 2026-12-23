// The private chain of the rehearsal environment: anvil, a restricted public door, and a proxy that misbehaves on
// request. It uses nothing but Node.js.
//   ANVIL_PORT (8545)   anvil itself. Only reachable inside Railway's private network, because it can change anything
//   PORT       (8080)   the public RPC for browsers, without the methods that control anvil or sign for its accounts
//   FAULT_PORT (8546)   /<channel>: the same RPC with faults that a test sets with PUT /control/<channel> (docs/11
//                       section 2)
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

const ANVIL_PORT = process.env.ANVIL_PORT ?? "8545";
const ANVIL = `http://127.0.0.1:${ANVIL_PORT}`;
const MAX_BODY = 8 * 1024 * 1024;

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

/** Reading, sending signed transactions, and nothing else. */
export const isPublicMethod = (method) =>
  /^(eth|net|web3)_[A-Za-z]+$/.test(method) && !/^eth_(accounts|sendTransaction|sign.*|setStorageAt)$/i.test(method);

export function publicServer({ upstream = ANVIL } = {}) {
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
        return send(response, JSON.parse(text).result ? 200 : 503, { ok: true });
      }
      if (request.method !== "POST") return send(response, 405, { error: "Send JSON-RPC requests with POST" }, cors);
      const body = await readBody(request);
      const calls = JSON.parse(body);
      const refused = [calls].flat().find((call) => !isPublicMethod(String(call?.method)));
      if (refused) return send(response, 200, failure(refused?.id, -32601, "This method isn't available here"), cors);
      send(response, 200, await forward(body, upstream), cors);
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
export function faultServer({ upstream = ANVIL } = {}) {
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

function run() {
  const args = [
    ["--host", "::"],
    ["--port", ANVIL_PORT],
    ["--chain-id", process.env.CHAIN_ID ?? "46630"],
    ["--block-time", "1"],
    // The newest rules that Robinhood Chain and Uniswap v4 both know.
    ["--hardfork", "prague"],
    // Quotes that cross thousands of ticks need more gas than a block on Ethereum has.
    ["--gas-limit", "1000000000"],
    ["--accounts", "1"],
    ["--balance", "1000000"],
    ["--state", process.env.STATE_FILE ?? "/data/state.json"],
    ["--state-interval", "60"],
    ["--allow-origin", "*"],
    ["--quiet"],
  ].flat();
  const anvil = spawn("anvil", args, { stdio: ["ignore", "inherit", "inherit"] });
  anvil.on("exit", (code) => {
    console.log(JSON.stringify({ level: "info", service: "chain", msg: "anvil ended", code }));
    process.exit(code ?? 1);
  });
  // anvil writes its state before it ends. This process ends with it.
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => anvil.kill("SIGINT"));
  publicServer().listen(Number(process.env.PORT ?? 8080), "::");
  faultServer().listen(Number(process.env.FAULT_PORT ?? 8546), "::");
  console.log(JSON.stringify({ level: "info", service: "chain", msg: "listening" }));
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) run();
