import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { type Address, KirealError } from "@kireal/engine";
import {
  BlockNotFoundError,
  encodeAbiParameters,
  encodeErrorResult,
  type Hex,
  HttpRequestError,
  hexToNumber,
  type PublicClient,
  parseAbi,
  TimeoutError,
  toEventSelector,
  toHex,
} from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRpc, isNodeTrouble, isRefusal } from "./clients.ts";
import { LogReader } from "./logs.ts";
import { nodeError } from "./testing.ts";

type Request = { readonly method: string; readonly params: unknown };
type Reply = { readonly status?: number; readonly body: unknown } | "hang up" | "say nothing";
const ok = (result: unknown): Reply => ({ body: { jsonrpc: "2.0", id: 1, result } });
const failure = (code: number, message: string, status = 200): Reply => ({
  status,
  body: { jsonrpc: "2.0", id: 1, error: { code, message } },
});

const servers: Server[] = [];
/** A node on this computer. Tests change what it says while it runs. */
async function startNode(says: Reply | ((request: Request) => Reply) = ok("0x1")) {
  const node = { says, asked: [] as Request[], opened: 0, url: "" };
  const server = createServer(async (request, response) => {
    node.opened++;
    let text = "";
    for await (const part of request) text += part;
    if (text) node.asked.push(JSON.parse(text));
    const reply = typeof node.says === "function" ? node.says(node.asked.at(-1) as Request) : node.says;
    if (reply === "hang up") request.socket.destroy();
    if (typeof reply === "string") return;
    const { status = 200, body } = reply;
    response.writeHead(status, { "content-type": "application/json" });
    response.end(typeof body === "string" ? body : JSON.stringify(body));
  });
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  node.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return node;
}
type Node = Awaited<ReturnType<typeof startNode>>;
afterEach(() => {
  vi.useRealTimers();
  for (const server of servers.splice(0)) {
    server.close();
    server.closeAllConnections();
  }
});

const START = 1_800_000_000_000;
/** Two nodes behind one RPC. The clock stands still until a test moves it. */
async function pair(first: Reply = ok("0x1"), second: Reply = ok("0x2")) {
  const [a, b] = [await startNode(first), await startNode(second)];
  const rpc = createRpc([a.url, b.url]);
  vi.useFakeTimers({ toFake: ["Date"], now: START });
  return { a, b, rpc };
}
const ask = (rpc: PublicClient) => rpc.request({ method: "eth_blockNumber" });
const wait = (ms: number) => vi.setSystemTime(Date.now() + ms);
/** Which nodes were asked by this. */
async function askedBy(nodes: Readonly<Record<string, Node>>, work: () => Promise<unknown>): Promise<string> {
  const before = Object.values(nodes).map(({ asked }) => asked.length);
  await work().catch(() => {});
  return Object.entries(nodes)
    .map(([name, { asked }], i) => name.repeat(asked.length - (before[i] as number)))
    .join("");
}

describe("an RPC with several URLs", () => {
  it("uses the first one as long as it works, and asks again each time", async () => {
    const { a, b, rpc } = await pair(ok("0x10"));
    // Blocks come every 100 ms, so an answer must never come from a cache.
    expect([await rpc.getBlockNumber(), await rpc.getBlockNumber()]).toEqual([16n, 16n]);
    expect(await rpc.getBalance({ address: `0x${"ab".repeat(20)}`, blockNumber: 7n })).toBe(16n);
    expect(a.asked.map(({ method }) => method)).toEqual(["eth_blockNumber", "eth_blockNumber", "eth_getBalance"]);
    expect(b.asked).toEqual([]);
  });

  it("asks the next one the very same thing when one is dead, busy or senseless", async () => {
    for (const says of [
      "hang up",
      { status: 500, body: "oops" },
      { status: 502, body: "<html>Bad gateway</html>" },
      { status: 429, body: "slow down" },
      { status: 200, body: "<html>Hello</html>" },
      failure(429, "Your app has exceeded its compute units per second capacity"),
      failure(429, "Too Many Requests", 429),
      failure(-32005, "daily request count exceeded, request rate limited"),
      failure(-32000, "missing trie node 12ab (path )"),
      failure(-32601, "the method isn't available"),
    ] as Reply[]) {
      const { a, b, rpc } = await pair(says, ok("0x20"));
      expect(await rpc.getBalance({ address: `0x${"ab".repeat(20)}`, blockNumber: 7n }), JSON.stringify(says)).toBe(
        32n,
      );
      expect(a.asked).toHaveLength(1);
      const [{ method, params } = { method: "", params: null }] = b.asked;
      expect({ method, params }).toEqual({ method: "eth_getBalance", params: [`0x${"ab".repeat(20)}`, "0x7"] });
      expect(a.asked[0]).toMatchObject({ method, params });
    }
  });

  it("leaves a dead one alone for a while, and then for longer and longer", async () => {
    const { a, b, rpc } = await pair("hang up");
    const next = () => askedBy({ a, b }, () => ask(rpc));
    expect(await next()).toBe("ab");
    for (const seconds of [5, 10, 20, 40, 80, 120, 120]) {
      // Until the time is over, no call waits for the dead one.
      wait(seconds * 1_000 - 1);
      expect(await next(), `${seconds} seconds`).toBe("b");
      wait(1);
      expect(await next(), `${seconds} seconds`).toBe("ab");
    }
    // Once it works again it's the first one, and its past is forgotten.
    a.says = ok("0x1");
    wait(120_000);
    expect([await next(), await next()]).toEqual(["a", "a"]);
    a.says = "hang up";
    expect([await next(), await next()]).toEqual(["ab", "b"]);
    wait(5_000);
    expect(await next()).toBe("ab");
  });

  it("counts calls that fail at the same moment as one failure", async () => {
    // A report sends six requests at a time, so one short interruption hits all of them.
    const { a, b, rpc } = await pair("hang up");
    const together = () => Promise.all(Array.from({ length: 6 }, () => ask(rpc)));
    expect(await askedBy({ a, b }, together)).toBe("aaaaaabbbbbb");
    wait(5_000);
    expect(await askedBy({ a, b }, () => ask(rpc))).toBe("ab");
  });

  it("asks a resting one after all if the others fail", async () => {
    const { a, b, rpc } = await pair("hang up");
    expect(await askedBy({ a, b }, () => ask(rpc))).toBe("ab");
    a.says = ok("0x1");
    b.says = "hang up";
    expect(await ask(rpc)).toBe("0x1");
    // Now the second one rests, and the first one is back.
    b.says = ok("0x2");
    expect(await askedBy({ a, b }, () => ask(rpc))).toBe("a");
    // The same the other way round: when both rest and the second one is back, nobody waits for the first one.
    a.says = b.says = "hang up";
    expect(await askedBy({ a, b }, () => ask(rpc))).toBe("aabb");
    b.says = ok("0x2");
    expect(await askedBy({ a, b }, () => ask(rpc))).toBe("ab");
    expect(await askedBy({ a, b }, () => ask(rpc))).toBe("b");
  });

  /** After which of these replies the next call goes to the same node again. */
  async function askedAgainAfter(replies: readonly Reply[]): Promise<string[]> {
    const again: string[] = [];
    for (const says of replies) {
      const { a, b, rpc } = await pair(says);
      const next = () => askedBy({ a, b }, () => ask(rpc));
      expect(await next()).toBe("ab");
      if ((await next()) !== "b") again.push(JSON.stringify(says));
    }
    return again;
  }

  it("leaves one alone that says it's busy", async () => {
    const replies: Reply[] = [
      { status: 429, body: "slow down" },
      { status: 503, body: "" },
      failure(429, "Your app has exceeded its compute units per second capacity"),
      failure(-32005, "daily request count exceeded, request rate limited"),
      failure(-32000, "Too Many Requests"),
    ];
    expect(await askedAgainAfter(replies)).toEqual([]);
  });

  it("leaves one alone whose HTTP status says that it's busy or down, whatever else it says", async () => {
    const replies: Reply[] = [
      failure(-32007, "50/second request limit reached", 429),
      failure(-32603, "no upstream is available", 503),
    ];
    expect(await askedAgainAfter(replies)).toEqual([]);
  });

  it("goes on using one that only lacks what this call needs", async () => {
    for (const message of [
      "historical state 0xab is not available",
      "missing trie node 12ab (path )",
      "header not found",
      "Archive requests require a personal token",
    ]) {
      const { a, b, rpc } = await pair(failure(-32000, message));
      const next = () => askedBy({ a, b }, () => ask(rpc));
      expect([await next(), await next()], message).toEqual(["ab", "ab"]);
    }
  });

  it("takes the refusal of a contract as the answer, and asks nobody else", async () => {
    for (const [code, message] of [
      [3, "execution reverted"],
      [-32000, "execution reverted"],
      [-32000, "out of gas"],
      [-32000, "invalid opcode: INVALID"],
    ] as const) {
      const { a, b, rpc } = await pair(failure(code, message));
      const call = () => rpc.call({ to: `0x${"ab".repeat(20)}`, data: "0x12345678" });
      const error = await call().catch((e) => e);
      expect(isRefusal(error), message).toBe(true);
      expect(await askedBy({ a, b }, call)).toBe("a");
      expect(b.asked).toEqual([]);
    }
  });

  it("tries all of them twice before it gives up, and then says that it's the node", async () => {
    const { a, b, rpc } = await pair("hang up", failure(-32000, "header not found"));
    const error = await ask(rpc).catch((e) => e);
    expect([a.asked.length, b.asked.length]).toEqual([2, 2]);
    expect(isNodeTrouble(error)).toBe(true);
    expect(isRefusal(error)).toBe(false);
    for (const says of ["hang up", { status: 500, body: "oops" }, { status: 200, body: "{" }] as Reply[]) {
      a.says = says;
      b.says = says;
      const trouble = await ask(rpc).catch((e) => e);
      expect(isNodeTrouble(trouble), JSON.stringify(says)).toBe(true);
    }
  });

  it("finds one that is back by the second try", async () => {
    const { a, b, rpc } = await pair("hang up", "hang up");
    a.says = () => (a.asked.length > 1 ? ok("0x5") : "hang up");
    expect(await ask(rpc)).toBe("0x5");
    expect([a.asked.length, b.asked.length]).toEqual([2, 1]);
  });

  it("gives up on one that never answers after eight seconds", async () => {
    const { a, b, rpc } = await pair("say nothing");
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: START });
    const answer = ask(rpc);
    while (a.asked.length === 0) await new Promise((done) => setImmediate(done));
    await vi.advanceTimersByTimeAsync(7_999);
    // This goes to the same server, so a call that went there before would have arrived by now.
    await fetch(b.url);
    expect(b.asked).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(await answer).toBe("0x2");
    // It rests, so the next call doesn't wait for it.
    expect(await askedBy({ a, b }, () => ask(rpc))).toBe("b");
  });

  it("asks the next one for a block that the first one doesn't have yet, and for the events in it", async () => {
    const [block, hash] = [{ number: "0x9", timestamp: "0x1", transactions: [] }, `0x${"11".repeat(32)}`];
    const event = {
      ...{ address: `0x${"ab".repeat(20)}`, topics: [], data: "0x", removed: false },
      ...{ blockNumber: "0x8", blockHash: hash, transactionHash: hash, transactionIndex: "0x0", logIndex: "0x0" },
    };
    /** What a node says that has the block 9, and one that hasn't. The second one only says that there's no event. */
    const [whole, behind] = [true, false].map((has) => ({ method }: Request): Reply => {
      if (method === "eth_getBlockByNumber") return ok(has ? block : null);
      return ok(method === "eth_getLogs" ? (has ? [event] : []) : "0x1");
    }) as [(request: Request) => Reply, (request: Request) => Reply];
    const { a, b, rpc } = await pair();
    [a.says, b.says] = [behind, whole];
    const search = () => rpc.getLogs({ fromBlock: 1n, toBlock: 9n });
    expect((await search()).map(({ blockNumber }) => blockNumber)).toEqual([8n]);
    expect([a, b].map(({ asked }) => asked.map(({ method }) => method))).toEqual([
      ["eth_getBlockByNumber"],
      ["eth_getBlockByNumber", "eth_getLogs"],
    ]);
    expect(await rpc.getBlock({ blockNumber: 9n })).toMatchObject({ number: 9n });
    // It's still good for everything else.
    expect(await askedBy({ a, b }, () => ask(rpc))).toBe("a");

    b.says = behind;
    for (const question of [
      search,
      () => rpc.getBlock({ blockNumber: 9n }),
      () => rpc.getBlock({ blockTag: "safe" }),
    ]) {
      const error = await question().catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(BlockNotFoundError);
      expect(isNodeTrouble(error)).toBe(true);
    }
    // The next blocks come soon.
    a.says = whole;
    expect(await search()).toHaveLength(1);
  });

  it("never opens an address that a contract sends it to", async () => {
    // EIP-3668 lets a contract answer with URLs that the client should ask. Here that would be a way into the network
    // of the server.
    const inside = await startNode(ok("0xsecret"));
    const contract = `0x${"ab".repeat(20)}` as Address;
    const abi = parseAbi([
      "error OffchainLookup(address sender, string[] urls, bytes callData, bytes4 callbackFunction, bytes extraData)",
    ]);
    // A client would open the first address with GET, and the second one with POST.
    for (const path of ["{sender}/{data}", ""]) {
      const args = [contract, [`${inside.url}/${path}`], "0x12", "0x12345678", "0x"] as const;
      const data = encodeErrorResult({ abi, errorName: "OffchainLookup", args });
      const { rpc } = await pair({
        body: { jsonrpc: "2.0", id: 1, error: { code: 3, message: "execution reverted", data } },
      });
      await expect(rpc.call({ to: contract, data: "0x12345678" })).rejects.toThrow();
    }
    expect(inside.opened).toBe(0);
  });

  it("needs at least one URL", () => {
    expect(() => createRpc([])).toThrow("at least one URL");
  });
});

describe("a reader of logs", () => {
  it("asks for fewer blocks when an answer is larger than what the client takes", async () => {
    // viem reads at most 10 MB of an answer. Here each block has a log of 120 KB, so a hundred of them are too many.
    const address = `0x${"ab".repeat(20)}` as Address;
    const events = parseAbi(["event Note(bytes text)"]);
    const hash = `0x${"11".repeat(32)}`;
    const log = {
      address,
      topics: [toEventSelector(events[0])],
      data: encodeAbiParameters([{ type: "bytes" }], [`0x${"00".repeat(60_000)}`]),
      blockHash: hash,
      transactionHash: hash,
      transactionIndex: "0x0",
      logIndex: "0x0",
      removed: false,
    };
    const node = await startNode(({ method, params }) => {
      if (method === "eth_getBlockByNumber") return ok({ transactions: [] });
      const [{ fromBlock, toBlock }] = params as [{ fromBlock: Hex; toBlock: Hex }];
      const [from, to] = [hexToNumber(fromBlock), hexToNumber(toBlock)];
      const blocks = Array.from({ length: to - from + 1 }, (_, i) => toHex(from + i));
      return ok(blocks.map((blockNumber) => ({ ...log, blockNumber })));
    });
    let now = START;
    const reader = new LogReader([node.url], {
      startRange: 100n,
      now: () => now,
      sleep: async (ms) => {
        now += ms;
        if (now > START + 600_000) throw new Error(`After ten minutes it still asks for all: ${node.asked.length}`);
      },
    });
    const logs = await reader.readAll({ address, events }, 1n, 100n, new AbortController().signal);
    expect(logs.map(({ blockNumber }) => blockNumber)).toEqual(Array.from({ length: 100 }, (_, i) => BigInt(i + 1)));
  });
});

/** Those that don't count as a refusal. */
const notRefused = (errors: readonly (readonly [code: number, message: string])[]) =>
  errors.filter(([code, message]) => !isRefusal(nodeError(code, message))).map(([, message]) => message);

describe("an error of an RPC", () => {
  it("is a contract's refusal if the node says that the call failed", () => {
    const errors = [
      // Geth and Nitro, which is what Robinhood Chain runs.
      [3, "execution reverted"],
      [3, "execution reverted: Pausable: paused"],
      [-32000, "execution reverted"],
      [-32000, "out of gas"],
      [-32000, "gas uint64 overflow"],
      [-32000, "contract creation code storage out of gas"],
      [-32000, "invalid opcode: opcode 0xfe not defined"],
      [-32000, "invalid jump destination"],
      [-32000, "stack underflow (0 <=> 1)"],
      [-32000, "stack limit reached 1024 (1023)"],
      [-32015, "VM execution error: revert"],
    ] as const;
    expect(notRefused(errors)).toEqual([]);
  });

  it("is a contract's refusal whatever words the contract has chosen", () => {
    // Nodes only use code 3 for this, and then they repeat what the contract said.
    const reasons = ["wrong state", "too many tokens", "wait for the next block", "transfer limit exceeded"];
    expect(notRefused(reasons.map((reason) => [3, `execution reverted: ${reason}`]))).toEqual([]);
  });

  it("is a contract's refusal in the words of anvil too, which is the chain of the rehearsal", () => {
    // Exactly what anvil 1.11 answers to a call that does each of these things.
    const errors = [
      "OutOfGas",
      "MemoryOOG",
      "OutOfOffset",
      "StackUnderflow",
      "StackOverflow",
      "InvalidJump",
      "OpcodeNotFound",
      "InvalidFEOpcode",
    ];
    expect(notRefused(errors.map((error) => [-32003, `EVM error ${error}`]))).toEqual([]);
  });

  it("isn't a refusal if the node lacks something or has had enough", () => {
    const errors = [
      [-32000, "historical state 0xab is not available"],
      [-32000, "missing trie node 12ab (path ) state 0x12 is not available, not found"],
      [-32000, "header not found"],
      [-32000, "block is out of range"],
      [-32000, "unknown block"],
      [-32602, "BlockOutOfRangeError: block height is 0 but requested was 65535"],
      [-32602, "Archive requests require a personal token"],
      [-32000, "state has been pruned"],
      [-32000, "execution aborted (timeout = 5s)"],
      [-32005, "limit exceeded"],
      [429, "Too Many Requests"],
      [-32601, "the method eth_call does not exist/is not available"],
      [-32603, "Internal error"],
    ] as const;
    expect(notRefused(errors)).toEqual(errors.map(([, message]) => message));
    for (const [code, message] of errors) expect(isNodeTrouble(nodeError(code, message)), message).toBe(true);
  });

  it("is only the node's trouble if a node was involved", () => {
    const url = "http://node";
    expect(isNodeTrouble(new HttpRequestError({ url, status: 500 }))).toBe(true);
    expect(isNodeTrouble(new TimeoutError({ url, body: {} }))).toBe(true);
    expect(isNodeTrouble(new BlockNotFoundError({ blockNumber: 7n }))).toBe(true);
    // Neither a limit of a report nor a mistake in the code is.
    for (const error of [
      new KirealError("TOO_MANY_CALLS", { limit: 400 }),
      new TypeError("x is undefined"),
      "text",
      null,
    ]) {
      expect(isNodeTrouble(error)).toBe(false);
      expect(isRefusal(error)).toBe(false);
    }
  });
});
