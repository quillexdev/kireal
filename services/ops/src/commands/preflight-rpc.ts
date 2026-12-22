import { DEAD, MAINNET, MULTICALL3, multicallAbi, TESTNET_WETH } from "@kireal/chain";
import type { Hex } from "@kireal/engine";
import { decodeFunctionResult, encodeFunctionData, erc20Abi, keccak256, toHex } from "viem";

const LOAD_PER_SECOND = 10;
/** The reporter's own limit. An endpoint that needs longer is of no use to it. */
const TIMEOUT = 8_000;
const INITIALIZE = keccak256(toHex("Initialize(bytes32,address,address,uint24,int24,address,uint160,int24)"));

interface Answer {
  ms: number;
  result?: unknown;
  /** A short reason: an HTTP status, an RPC error message, or a network error. */
  error?: string;
  limited: boolean;
}

async function ask(url: string, method: string, params: unknown[]): Promise<Answer> {
  const started = performance.now();
  const done = (rest: Omit<Answer, "ms">): Answer => ({ ms: Math.round(performance.now() - started), ...rest });
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(TIMEOUT),
    });
    const text = await response.text();
    if (response.status === 429) return done({ error: "HTTP 429", limited: true });
    let body: { result?: unknown; error?: { code?: number; message?: string } };
    try {
      body = JSON.parse(text);
    } catch {
      return done({ error: `HTTP ${response.status}, not JSON`, limited: false });
    }
    if (body.error) {
      const message = String(body.error.message ?? body.error.code ?? "error").slice(0, 90);
      return done({ error: message, limited: /rate|limit exceeded|too many req/i.test(message) });
    }
    return done({ result: body.result, limited: false });
  } catch (error) {
    const cause = error instanceof Error ? (error.name === "TimeoutError" ? "timeout" : error.message) : String(error);
    return done({ error: cause.slice(0, 90), limited: false });
  }
}

const hex = (value: bigint | number): Hex => `0x${value.toString(16)}`;
const describe = (a: Answer, ok: (result: unknown) => string) =>
  a.error ? `no: ${a.error}` : `${ok(a.result)} in ${a.ms} ms`;
const percentile = (sorted: readonly number[], p: number) =>
  sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;

export interface RpcReport {
  host: string;
  chainId: number | null;
  head: number | null;
  blockHash: string | null;
  blockMs: number | null;
  logs: Record<string, string>;
  state: Record<string, string>;
  multicall: string;
  load: { sent: number; ok: number; limited: number; failed: number; p50: number; p95: number } | null;
}

/** Measures one endpoint as docs/10 section 5 describes. `atBlock` lets every endpoint report the same block's hash. */
async function measure(url: string, chainId: number, atBlock: number, seconds: number): Promise<RpcReport> {
  const mainnet = chainId === MAINNET.chainId;
  const weth = mainnet ? MAINNET.uniswap.weth : TESTNET_WETH;
  const balanceOf = (account: Hex) => encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [account] });
  const report: RpcReport = {
    host: new URL(url).host,
    chainId: null,
    head: null,
    blockHash: null,
    blockMs: null,
    logs: {},
    state: {},
    multicall: "",
    load: null,
  };
  const id = await ask(url, "eth_chainId", []);
  if (id.error) {
    report.multicall = `no: ${id.error}`;
    return report;
  }
  report.chainId = Number(id.result);
  const head = Number((await ask(url, "eth_blockNumber", [])).result ?? 0);
  report.head = head;
  if (!head) return report;

  type Block = { hash?: string; timestamp?: string } | null;
  const [same, newest, older] = (
    await Promise.all(
      [atBlock, head, Math.max(1, head - 50_000)].map((n) => ask(url, "eth_getBlockByNumber", [hex(n), false])),
    )
  ).map((a) => a.result as Block);
  report.blockHash = same?.hash ?? null;
  const spanned = Math.min(50_000, head - 1);
  report.blockMs =
    newest?.timestamp && older?.timestamp
      ? ((Number(newest.timestamp) - Number(older.timestamp)) * 1000) / spanned
      : null;
  const perSecond = 1000 / (report.blockMs || 100);

  const address = mainnet ? MAINNET.uniswap.poolManager : weth;
  const logs = [1_000, 10_000, 100_000].map(async (range) => {
    const filter = {
      address,
      topics: mainnet ? [INITIALIZE] : [],
      fromBlock: hex(Math.max(0, head - range + 1)),
      toBlock: hex(head),
    };
    report.logs[range] = describe(await ask(url, "eth_getLogs", [filter]), (r) => `${(r as unknown[]).length} logs`);
  });
  await Promise.all(logs);
  const ages = Object.entries({ "10 s": 10, "5 min": 300, "1 h": 3600, "1 day": 86_400 }).map(async ([name, age]) => {
    const block = hex(Math.max(1, Math.round(head - age * perSecond)));
    report.state[name] = describe(
      await ask(url, "eth_call", [{ to: weth, data: balanceOf(DEAD) }, block]),
      () => "yes",
    );
  });
  await Promise.all(ages);
  const calls = Array.from({ length: 500 }, (_, i) => ({
    target: weth,
    allowFailure: false,
    callData: balanceOf(`0x${(i + 1).toString(16).padStart(40, "0")}`),
  }));
  const data = encodeFunctionData({ abi: multicallAbi, functionName: "aggregate3", args: [calls] });
  report.multicall = describe(await ask(url, "eth_call", [{ to: MULTICALL3, data }, hex(head)]), (r) => {
    const results = decodeFunctionResult({ abi: multicallAbi, functionName: "aggregate3", data: r as Hex });
    return `${results.filter((x) => x.success).length} answers`;
  });

  // A steady load, sent on time whether or not earlier requests have come back.
  const sent: Promise<Answer>[] = [];
  const total = LOAD_PER_SECOND * seconds;
  const started = performance.now();
  for (let i = 0; i < total; i++) {
    const wait = started + (i * 1000) / LOAD_PER_SECOND - performance.now();
    if (wait > 0) await new Promise((done) => setTimeout(done, wait));
    sent.push(ask(url, "eth_call", [{ to: weth, data: balanceOf(DEAD) }, "latest"]));
  }
  const answers = await Promise.all(sent);
  const good = answers
    .filter((a) => !a.error)
    .map((a) => a.ms)
    .sort((a, b) => a - b);
  const limited = answers.filter((a) => a.limited).length;
  report.load = {
    sent: total,
    ok: good.length,
    limited,
    failed: total - good.length - limited,
    p50: percentile(good, 0.5),
    p95: percentile(good, 0.95),
  };
  return report;
}

const cell = (text: string) => text.replaceAll("|", "/");
export function formatRpcReports(reports: readonly RpcReport[]): string {
  const head = [
    "Host",
    "Chain",
    "Block time",
    "Logs 1,000",
    "Logs 10,000",
    "Logs 100,000",
    "State 10 s",
    "5 min",
    "1 h",
    "1 day",
    "500 calls",
    "10/s",
    "p50 / p95",
  ];
  const rows = reports.map((r) => [
    r.host,
    r.chainId ?? "none",
    r.blockMs ? `${r.blockMs.toFixed(0)} ms` : "",
    ...["1000", "10000", "100000"].map((k) => r.logs[k] ?? ""),
    ...["10 s", "5 min", "1 h", "1 day"].map((k) => r.state[k] ?? ""),
    r.multicall,
    r.load ? `${r.load.ok} of ${r.load.sent} answered, ${r.load.limited} limited, ${r.load.failed} failed` : "",
    r.load ? `${r.load.p50} / ${r.load.p95} ms` : "",
  ]);
  return [head, head.map(() => "---"), ...rows]
    .map((row) => `| ${row.map((c) => cell(String(c))).join(" | ")} |`)
    .join("\n");
}

/** preflight-rpc <chain ID> [--seconds <n>] <url> <url> ... */
export async function preflightRpc(args: readonly string[]): Promise<boolean> {
  const rest = [...args];
  const chainId = Number(rest.shift());
  let seconds = 60;
  if (rest[0] === "--seconds") {
    rest.shift();
    seconds = Number(rest.shift());
  }
  if (!Number.isInteger(chainId) || !(seconds > 0) || rest.length === 0)
    throw new Error("Usage: preflight-rpc <chain ID> [--seconds <n>] <url>...");
  const heads = await Promise.all(rest.map((url) => ask(url, "eth_blockNumber", [])));
  const known = heads.flatMap((a) => (a.error ? [] : [Number(a.result)]));
  // A little below the slowest endpoint that isn't far behind, so that all of them have the block.
  const newest = Math.max(...known);
  const atBlock = Math.min(...known.filter((n) => n > newest - 3000)) - 20;
  const reports = await Promise.all(rest.map((url) => measure(url, chainId, atBlock, seconds)));
  console.log(formatRpcReports(reports));
  console.log(`\nHash of block ${atBlock}:`);
  for (const r of reports) console.log(`- ${r.host}: ${r.blockHash ?? "none"}, head ${r.head ?? "none"}`);
  return reports.some((r) => r.chainId === chainId && r.load !== null && r.load.ok === r.load.sent);
}
