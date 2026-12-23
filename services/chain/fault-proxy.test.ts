import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { mnemonicToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { faultServer, isPublicMethod, newWords, publicServer, readSettings } from "./fault-proxy.mjs";

const servers: Server[] = [];
/** What reached the node, as it was sent. */
const seen: string[] = [];
async function listen(server: Server): Promise<string> {
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
let open = "";
let faulty = "";
beforeAll(async () => {
  const node = createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    seen.push(body);
    const { id, method } = JSON.parse(body);
    response.end(
      JSON.stringify({ jsonrpc: "2.0", id, result: method === "eth_blockNumber" ? "0x10" : `0xaabb ${method}` }),
    );
  });
  const upstream = await listen(node);
  open = await listen(publicServer({ upstream }));
  faulty = await listen(faultServer({ upstream }));
});
afterAll(() => {
  for (const server of servers) server.close();
});
const post = (url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const call = async (url: string, method: string, params: unknown[] = []) =>
  (await post(url, { jsonrpc: "2.0", id: 1, method, params })).json();
const setFault = (channel: string, fault: unknown) =>
  fetch(`${faulty}/control/${channel}`, { method: "PUT", body: JSON.stringify(fault) });

describe("public RPC of the rehearsal chain", () => {
  it("lets browsers read and send signed transactions, but nobody can control the chain", async () => {
    for (const method of [
      "eth_blockNumber",
      "eth_call",
      "eth_chainId",
      "eth_estimateGas",
      "eth_getBlockByNumber",
      "eth_getCode",
      "eth_getLogs",
      "eth_getTransactionReceipt",
      "eth_sendRawTransaction",
      "net_version",
      "web3_clientVersion",
    ]) {
      expect(isPublicMethod(method), method).toBe(true);
    }
    for (const method of [
      // These change the chain, or how it makes its blocks.
      "anvil_setBalance",
      "eth_setStorageAt",
      "evm_mine",
      "hardhat_setCode",
      "tenderly_setBalance",
      "eth_submitHashrate",
      "eth_submitWork",
      // These send for an account without its key, or sign with a key that anvil has.
      "eth_resend",
      "eth_sendTransaction",
      "eth_sendTransactionSync",
      "eth_sendUnsignedTransaction",
      "eth_sign",
      "eth_signRawTransaction",
      "eth_signTransaction",
      "eth_signTypedData_v4",
      "personal_sign",
      // One way to send is enough, and nobody needs to know which account anvil pays from.
      "eth_sendRawTransactionConditional",
      "eth_sendRawTransactionSync",
      "eth_accounts",
      "eth_requestAccounts",
      // Expensive ones, and what isn't a method at all.
      "debug_traceTransaction",
      "txpool_content",
      "ETH_CALL",
      "eth_call ",
      "undefined",
      "",
    ]) {
      expect(isPublicMethod(method), method).toBe(false);
    }
    expect(await call(open, "eth_call")).toMatchObject({ result: "0xaabb eth_call" });
    expect(await call(open, "anvil_setBalance")).toMatchObject({ error: { code: -32601 } });
    // One bad call in a batch refuses the whole batch.
    const batch = [
      { id: 1, method: "eth_call" },
      { id: 2, method: "anvil_reset" },
    ];
    expect(await (await post(open, batch)).json()).toMatchObject({ error: { code: -32601 } });
    expect(await (await post(open, { id: 1, method: ["eth_call"] })).json()).toMatchObject({ error: { code: -32601 } });
  });

  it("passes on what it has checked, not a second method that hides in the same call", async () => {
    const body = '{"jsonrpc":"2.0","id":7,"method":"eth_sendUnsignedTransaction","method":"eth_call","params":["0x1"]}';
    const answer = await fetch(open, { method: "POST", body });
    expect(await answer.json()).toMatchObject({ id: 7, result: "0xaabb eth_call" });
    expect(seen.at(-1)).toBe('{"jsonrpc":"2.0","id":7,"method":"eth_call","params":["0x1"]}');
  });

  it("refuses what isn't a call at all, so that no other call gets through behind it", async () => {
    const before = seen.length;
    for (const nothing of [null, false, 0, "", []]) {
      const batch = [nothing, { id: 2, method: "anvil_reset" }];
      expect(await (await post(open, batch)).json()).toMatchObject({ id: null, error: { code: -32601 } });
    }
    expect(await (await post(open, null)).json()).toMatchObject({ id: null, error: { code: -32601 } });
    expect(seen).toHaveLength(before);
  });

  it("answers health checks and browsers' preflight requests", async () => {
    const health = async (url: string) => {
      const answer = await fetch(`${url}/healthz`);
      return [answer.status, await answer.json()];
    };
    expect(await health(open)).toEqual([200, { ok: true }]);
    await setFault("sick", { errors: { eth_blockNumber: { code: -32000, message: "no blocks" } } });
    expect(await health(await listen(publicServer({ upstream: `${faulty}/sick` })))).toEqual([503, { ok: false }]);
    const preflight = await fetch(open, { method: "OPTIONS" });
    expect([preflight.status, preflight.headers.get("access-control-allow-origin")]).toEqual([204, "*"]);
    expect((await post(open, "not a call")).status).toBe(200);
    expect((await fetch(open, { method: "POST", body: "{" })).status).toBe(400);
  });
});

describe("fault proxy", () => {
  it("does nothing until a test asks for a fault, and only on that channel", async () => {
    await setFault("b", { errors: { eth_getLogs: { code: -32000, message: "no logs" } } });
    expect(await call(`${faulty}/b`, "eth_getLogs")).toMatchObject({ error: { message: "no logs" } });
    expect(await call(`${faulty}/a`, "eth_getLogs")).toMatchObject({ result: "0xaabb eth_getLogs" });
    await fetch(`${faulty}/control/b`, { method: "DELETE" });
    expect(await call(`${faulty}/b`, "eth_getLogs")).toMatchObject({ result: "0xaabb eth_getLogs" });
  });

  it("changes answers, limits ranges, answers late and goes down", async () => {
    await setFault("b", {
      rewrite: [{ method: "eth_call", find: "aabb", replace: "aabc" }],
      maxLogRange: 10,
      delayMs: 50,
    });
    const started = performance.now();
    expect(await call(`${faulty}/b`, "eth_call")).toMatchObject({ result: "0xaabc eth_call" });
    expect(performance.now() - started).toBeGreaterThan(45);
    const range = (toBlock: string) => [{ fromBlock: "0x1", toBlock }];
    expect(await call(`${faulty}/b`, "eth_getLogs", range("0xa"))).toMatchObject({ result: "0xaabb eth_getLogs" });
    expect(await call(`${faulty}/b`, "eth_getLogs", range("0xb"))).toMatchObject({ error: { code: -32602 } });
    await setFault("b", { downAfter: 1 });
    expect(await call(`${faulty}/b`, "eth_call")).toMatchObject({ result: "0xaabb eth_call" });
    await expect(call(`${faulty}/b`, "eth_call")).rejects.toThrow();
  });
});

describe("settings", () => {
  it("has usual values, and takes others", () => {
    const usual = { anvilPort: 8545, publicPort: 8080, faultPort: 8546, chainId: 46630, stateFile: "/data/state.json" };
    expect(readSettings({})).toEqual(usual);
    expect(readSettings({ PORT: "21003", CHAIN_ID: "31337" })).toEqual({ ...usual, publicPort: 21003, chainId: 31337 });
  });

  it.each([
    [{ PORT: "80a" }, "PORT has to be a whole number from 1 to 65535"],
    [{ PORT: "" }, "PORT has to be a whole number from 1 to 65535"],
    [{ ANVIL_PORT: "65536" }, "ANVIL_PORT has to be a whole number from 1 to 65535"],
    [{ FAULT_PORT: "-1" }, "FAULT_PORT has to be a whole number from 1 to 65535"],
    [{ CHAIN_ID: "46630.5" }, "CHAIN_ID has to be a whole number from 1 to 999999999999999"],
    [{ CHAIN_ID: "0x1237" }, "CHAIN_ID has to be a whole number from 1 to 999999999999999"],
    [{ CHAIN_ID: "4663" }, "CHAIN_ID is the ID of the real network"],
    [{ PORT: "8546" }, "ANVIL_PORT, PORT and FAULT_PORT have to be three different ports"],
    [
      { PORT: "0", CHAIN_ID: "none" },
      "PORT has to be a whole number from 1 to 65535. CHAIN_ID has to be a whole number from 1 to 999999999999999",
    ],
  ])("says what is wrong with %j", (env, message) => {
    expect(() => readSettings(env)).toThrow(new Error(message));
  });
});

/** These run the whole service with a real anvil, as its container does. */
describe("the chain's own account", () => {
  /** Everybody knows the key of this one. Anvil gives it all funds if it isn't told otherwise. */
  const usual = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266";
  const somebody = "0x00000000000000000000000000000000000abcde";
  const eth = (amount: bigint) => amount * 10n ** 18n;
  const folder = mkdtempSync(join(tmpdir(), "chain-"));
  const running = new Set<ReturnType<typeof spawn>>();
  afterAll(() => {
    // What a failed test leaves. Each of them leads a group, so its anvil ends with it.
    for (const { pid } of running) if (pid) process.kill(-pid, "SIGKILL");
    rmSync(folder, { recursive: true });
  });

  async function freePorts(count: number): Promise<string[]> {
    const taken = Array.from({ length: count }, () => createServer().listen(0));
    await Promise.all(taken.map((server) => once(server, "listening")));
    const ports = taken.map((server) => String((server.address() as AddressInfo).port));
    await Promise.all(taken.map((server) => new Promise((done) => server.close(done))));
    return ports;
  }
  function start(program: string, args: string[], env: Record<string, string> = {}) {
    // Containers report the host's cores, and anvil would start a thread for each of them.
    const threads = { TOKIO_WORKER_THREADS: "2", RAYON_NUM_THREADS: "2" };
    const child = spawn(program, args, {
      env: { PATH: process.env.PATH, HOME: folder, ...threads, ...env },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    running.add(child);
    const output: string[] = [];
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (part) => output.push(String(part)));
    const end = once(child, "close").then(([code]) => {
      running.delete(child);
      return { code, output: output.join("") };
    });
    return { child, output, end };
  }
  async function startChain(name: string) {
    const [port = "", anvil = "", fault = ""] = await freePorts(3);
    const stateFile = join(folder, name, "state.json");
    const program = fileURLToPath(new URL("fault-proxy.mjs", import.meta.url));
    const env = { PORT: port, ANVIL_PORT: anvil, FAULT_PORT: fault, STATE_FILE: stateFile };
    const { child, output, end } = start(process.execPath, [program], env);
    await vi.waitFor(() => expect(output.join("")).toContain('"listening"'), { timeout: 30_000, interval: 50 });
    return {
      door: `http://127.0.0.1:${port}`,
      anvil: `http://127.0.0.1:${anvil}`,
      stop: () => {
        child.kill("SIGTERM");
        return end;
      },
    };
  }
  const ask = async (url: string, method: string, params: unknown[] = []) => {
    const answer = await post(url, { jsonrpc: "2.0", id: 1, method, params });
    const { result, error } = JSON.parse(await answer.text());
    if (error) throw new Error(error.message);
    return result;
  };
  const balance = async (url: string, address: string) => BigInt(await ask(url, "eth_getBalance", [address, "latest"]));
  /** What `ops` does to pay on this chain (services/ops/src/lib/anvil.ts). */
  async function pay(anvil: string, to: string, value: bigint): Promise<string> {
    const [from] = await ask(anvil, "eth_accounts");
    const hash = await ask(anvil, "eth_sendTransaction", [{ from, to, value: `0x${value.toString(16)}` }]);
    await vi.waitFor(async () => expect(await ask(anvil, "eth_getTransactionReceipt", [hash])).not.toBeNull(), 10_000);
    return from;
  }

  it("has words that nobody else knows, and that no log shows", () => {
    const words = newWords().split(" ");
    expect(words).toHaveLength(24);
    expect(newWords().split(" ")).not.toEqual(words);
  });

  it("pays on a new chain, after a restart and after a reset, always from the same account", async () => {
    const file = join(folder, "mnemonic");
    const first = await startChain(".");
    const account = await pay(first.anvil, somebody, eth(5n));
    const words = readFileSync(file, "utf8");
    expect(account).toBe(mnemonicToAccount(words).address.toLowerCase());
    // Only its owner can read the words.
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(await balance(first.door, usual)).toBe(0n);
    await expect(ask(first.door, "eth_accounts")).rejects.toThrow("isn't available here");
    const ended = await first.stop();
    expect(ended.code).toBe(0);
    for (const word of ["mnemonic", "Private Key", words.slice(0, 20)]) expect(ended.output).not.toContain(word);

    const second = await startChain(".");
    expect(await balance(second.door, somebody)).toBe(eth(5n));
    expect(await balance(second.door, account)).toBe(eth(1_000_000n));
    expect(await pay(second.anvil, somebody, eth(2n))).toBe(account);
    expect(await balance(second.door, somebody)).toBe(eth(7n));

    await ask(second.anvil, "anvil_reset");
    expect(await balance(second.door, somebody)).toBe(0n);
    expect(await balance(second.door, usual)).toBe(0n);
    expect(await pay(second.anvil, somebody, eth(3n))).toBe(account);
    await second.stop();
  });

  it("takes over a chain that was made with anvil's usual words, and leaves nothing in their account", async () => {
    const [port = ""] = await freePorts(1);
    const url = `http://127.0.0.1:${port}`;
    const args = `--port ${port} --chain-id 46630 --hardfork prague --accounts 1 --balance 1000000 --block-time 1 --quiet`;
    const old = start("anvil", [...args.split(" "), "--state", join(folder, "old", "state.json")]);
    await vi.waitFor(async () => expect(await ask(url, "eth_chainId")).toBe("0xb626"), 30_000);
    expect(await pay(url, somebody, eth(5n))).toBe(usual);
    old.child.kill("SIGINT");
    await old.end;

    const taken = await startChain("old");
    expect(await balance(taken.door, usual)).toBe(0n);
    expect(await balance(taken.door, somebody)).toBe(eth(5n));
    const account = await pay(taken.anvil, somebody, eth(1n));
    expect(account).not.toBe(usual);
    expect(await balance(taken.door, somebody)).toBe(eth(6n));
    await taken.stop();
  });

  it("doesn't start with a wrong setting, and says which one", async () => {
    const program = fileURLToPath(new URL("fault-proxy.mjs", import.meta.url));
    const { code, output } = await start(process.execPath, [program], { CHAIN_ID: "rehearsal" }).end;
    expect(code).toBe(1);
    expect(JSON.parse(output)).toMatchObject({ level: "error", msg: expect.stringContaining("CHAIN_ID has to be") });
  });

  it("doesn't tell the words when anvil isn't there", async () => {
    const program = fileURLToPath(new URL("fault-proxy.mjs", import.meta.url));
    const env = { PATH: "/nowhere", STATE_FILE: join(folder, "none.json") };
    const { code, output } = await start(process.execPath, [program], env).end;
    expect(code).toBe(1);
    expect(JSON.parse(output)).toEqual({
      level: "error",
      service: "chain",
      msg: "anvil can't be started",
      code: "ENOENT",
    });
  });
});
