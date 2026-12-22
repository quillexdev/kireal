import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { faultServer, isPublicMethod, publicServer } from "./fault-proxy.mjs";

const servers: Server[] = [];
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
const post = (url: string, body: unknown) => fetch(url, { method: "POST", body: JSON.stringify(body) });
const call = async (url: string, method: string, params: unknown[] = []) =>
  (await post(url, { jsonrpc: "2.0", id: 1, method, params })).json();
const setFault = (channel: string, fault: unknown) =>
  fetch(`${faulty}/control/${channel}`, { method: "PUT", body: JSON.stringify(fault) });

describe("public RPC of the rehearsal chain", () => {
  it("lets browsers read and send signed transactions, but nobody can control the chain", async () => {
    for (const method of ["eth_call", "eth_sendRawTransaction", "eth_getLogs", "net_version", "web3_clientVersion"]) {
      expect(isPublicMethod(method), method).toBe(true);
    }
    for (const method of [
      "anvil_setBalance",
      "evm_mine",
      "hardhat_setCode",
      "debug_traceTransaction",
      "eth_sendTransaction",
      "eth_accounts",
      "eth_sign",
      "eth_signTypedData_v4",
      "personal_sign",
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
  });

  it("answers health checks and browsers' preflight requests", async () => {
    expect((await fetch(`${open}/healthz`)).status).toBe(200);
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
