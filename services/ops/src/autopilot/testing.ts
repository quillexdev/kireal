// What the tests of the launch share: attempts whose pauses take no time, and a network in memory with accounts.
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { json } from "node:stream/consumers";
import { type ChainConfig, createRpc, MAINNET } from "@kireal/chain";
import { type FakeContract, nodeError } from "@kireal/chain/testing";
import type { Address, Hex } from "@kireal/engine";
import type { Launch } from "@kireal/service-shared/launch";
import type { Log } from "@kireal/service-shared/log";
import {
  hexToBigInt,
  keccak256,
  parseTransaction,
  RpcRequestError,
  recoverTransactionAddress,
  size,
  type TransactionSerialized,
  toHex,
} from "viem";
import { english, generateMnemonic, generatePrivateKey } from "viem/accounts";
import type { OpsContext } from "../context.ts";
import { readWallets } from "../lib/wallets.ts";
import type { Attempt, Detail } from "./steps.ts";

/** An attempt of a step that isn't kept anywhere. It says what the step has waited for. */
export function attemptWith(
  detail: Detail = {},
  {
    onKeep = () => {},
    onRest = () => {},
    onWait = () => {},
  }: {
    readonly onKeep?: (detail: Detail) => void;
    readonly onRest?: (ms: number) => void;
    /** `times` is how often it has waited by now. */
    readonly onWait?: (times: number) => unknown;
  } = {},
) {
  let current = detail;
  const waits: { readonly note: string; readonly minutes: number }[] = [];
  const attempt: Attempt = {
    get detail() {
      return current;
    },
    async keep(changes) {
      current = { ...current, ...changes };
      onKeep(current);
    },
    async wait(note, ms) {
      waits.push({ note, minutes: ms / 60_000 });
      await onWait(waits.length);
    },
    async rest(ms) {
      onRest(ms);
    },
  };
  return { attempt, waits, note: () => current.note };
}

export interface LocalServer {
  readonly url: string;
  close(): Promise<void>;
}
export async function listen(answer: RequestListener): Promise<LocalServer> {
  const server = createServer(answer);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    async close() {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    },
  };
}

/** What the other environment has written down about the launch, as far as it matters to this one. */
export function launchRecord({
  commit,
  done = [],
  passed = false,
  items = [],
  mainnet = "locked",
}: {
  readonly commit: string;
  /** The steps of the test network that are done. */
  readonly done?: readonly string[];
  readonly passed?: boolean;
  readonly items?: Launch["gate"]["items"];
  readonly mainnet?: Launch["mainnet"]["state"];
}): Launch {
  const steps = ["T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8"].map((id) => {
    const state = done.includes(id) ? ("done" as const) : ("pending" as const);
    return { id, state, tx: null, note: null, at: null };
  });
  const address = `0x${"7".repeat(40)}`;
  return {
    commit,
    testnet: { state: "running", address, requiredWei: "3", balanceWei: "2", steps },
    gate: { passed, checkedAt: null, items },
    mainnet: { state: mainnet, address: null, requiredWei: null, steps: [] },
  };
}
/** The API of the other environment. Without a launch, nothing is written there yet. */
export async function otherApi(): Promise<LocalServer & { readonly says: { launch: Launch | null; isAway: boolean } }> {
  const says: { launch: Launch | null; isAway: boolean } = { launch: null, isAway: false };
  const server = await listen(({ url }, response) => {
    const code = says.isAway ? 503 : says.launch && url === "/v1/internal/launch" ? 200 : 404;
    response.writeHead(code).end(JSON.stringify(says.launch));
  });
  return { ...server, says };
}

const lower = (address: string) => address.toLowerCase() as Address;

interface Mined {
  readonly hash: Hex;
  readonly from: Address;
  readonly nonce: number;
  readonly block: bigint;
}
interface Call {
  readonly from?: Address;
  readonly to?: Address;
  readonly value?: Hex;
  readonly data?: Hex;
  readonly maxFeePerGas?: Hex;
}

/**
 * A node with accounts in memory. Like a real one, it only takes a transaction from somebody who could pay the most
 * that it may cost, and each one gets a block of its own.
 */
export class FakeNode {
  head = 1_000n;
  /** In wei. This network has no tips. */
  gasPrice = 20_000_000n;
  /** What a payment without data uses. On the real network that also pays for data on Ethereum. */
  transferGas = 21_000n;
  /** It has forgotten the state of all blocks before this one. */
  oldest = 0n;
  /** Blocks with the same number have another hash if they belong to another history. */
  history = 0n;
  /** Runs before each request. It may throw what a node would answer, or change something. */
  before: (method: string) => void = () => {};
  /** It doesn't answer at all then. */
  isAway = false;
  readonly balances = new Map<Address, bigint>();
  readonly contracts = new Map<Address, FakeContract>();
  /** What a transaction to a contract does, in addition to what it costs. */
  readonly effects = new Map<Address, (from: Address, data: Hex) => void>();
  readonly mined: Mined[] = [];
  requests = 0;

  constructor(readonly chainId = MAINNET.chainId) {}

  balanceOf(address: string): bigint {
    return this.balances.get(lower(address)) ?? 0n;
  }
  add(address: string, value: bigint): void {
    this.balances.set(lower(address), this.balanceOf(address) + value);
  }

  /** Answers over HTTP, as the clients expect it. */
  readonly serve = (): Promise<LocalServer> =>
    listen(async (request, response) => {
      const { id, method, params = [] } = (await json(request)) as { id: number; method: string; params?: unknown[] };
      this.requests++;
      const reply = (body: object) => response.end(JSON.stringify({ jsonrpc: "2.0", id, ...body }));
      try {
        if (this.isAway) return void response.writeHead(503).end();
        this.before(method);
        reply({ result: await this.answer(method, params) });
      } catch (error) {
        const { code, details } = error instanceof RpcRequestError ? error : { code: -32602, details: String(error) };
        reply({ error: { code, message: details } });
      }
    });

  private async answer(method: string, params: readonly unknown[]): Promise<unknown> {
    const [first, second] = params as [string, unknown];
    switch (method) {
      case "eth_chainId":
        return toHex(this.chainId);
      case "eth_blockNumber":
        return toHex(this.head);
      case "eth_gasPrice":
        return toHex(this.gasPrice);
      case "eth_maxPriorityFeePerGas":
        return "0x0";
      case "eth_getCode":
        return this.contracts.has(lower(first)) ? "0x01" : "0x";
      case "eth_getBalance":
        this.stateAt(second);
        return toHex(this.balanceOf(first));
      case "eth_getTransactionCount":
        return toHex(this.countOf(lower(first), this.stateAt(second)));
      case "eth_getBlockByNumber":
        return this.blockAt(this.numberOf(first));
      case "eth_estimateGas":
        return toHex(this.estimate(params[0] as Call));
      case "eth_call": {
        const { to = "0x", data = "0x" } = params[0] as Call;
        return this.contracts.get(lower(to))?.(data) ?? "0x";
      }
      case "eth_sendRawTransaction":
        return this.take(first as TransactionSerialized);
      case "eth_getTransactionReceipt":
        return this.receiptOf(first);
      default:
        throw nodeError(-32601, `the method ${method} does not exist`);
    }
  }

  private numberOf(block: unknown): bigint {
    return block === "latest" || block === "pending" ? this.head : hexToBigInt(block as Hex);
  }
  private stateAt(block: unknown): bigint {
    const number = this.numberOf(block);
    if (number < this.oldest) throw nodeError(-32000, "missing trie node");
    return number;
  }
  private countOf(address: Address, block: bigint): number {
    return this.mined.filter((sent) => sent.from === address && sent.block <= block).length;
  }
  private hashOf(block: bigint): Hex {
    return toHex((this.history << 64n) | block, { size: 32 });
  }
  private blockAt(number: bigint): object | null {
    if (number > this.head) return null;
    const transactions = this.mined
      .filter(({ block }) => block === number)
      .map(({ block, nonce, ...sent }) => ({ ...sent, nonce: toHex(nonce), blockNumber: toHex(block), type: "0x2" }));
    const header = { number: toHex(number), hash: this.hashOf(number), baseFeePerGas: toHex(this.gasPrice) };
    return { ...header, timestamp: toHex(1_800_000_000n + number), transactions };
  }

  private gasOf(data: Hex): bigint {
    return this.transferGas + 16n * BigInt(size(data));
  }
  private estimate({ from = "0x", value = "0x0", data = "0x", maxFeePerGas = "0x0" }: Call): bigint {
    const gas = this.gasOf(data);
    // With a price, somebody has to be there who can pay it.
    if (this.balanceOf(from) < hexToBigInt(value) + gas * hexToBigInt(maxFeePerGas)) {
      throw nodeError(-32000, "insufficient funds for transfer");
    }
    return gas;
  }

  private async take(raw: TransactionSerialized): Promise<Hex> {
    const { chainId, data = "0x", gas = 0n, maxFeePerGas = 0n, nonce = 0, to, value = 0n } = parseTransaction(raw);
    const from = lower(await recoverTransactionAddress({ serializedTransaction: raw }));
    const used = this.gasOf(data);
    const refusal =
      (chainId !== this.chainId && "invalid chain id for signer") ||
      (nonce !== this.countOf(from, this.head) && "invalid nonce") ||
      (gas < used && "intrinsic gas too low") ||
      (maxFeePerGas < this.gasPrice && "max fee per gas less than block base fee") ||
      (this.balanceOf(from) < gas * maxFeePerGas + value && "insufficient funds for gas * price + value");
    if (refusal) throw nodeError(-32000, refusal);
    const receiver = lower(to ?? "0x");
    this.add(from, -used * this.gasPrice - value);
    this.add(receiver, value);
    this.effects.get(receiver)?.(from, data);
    const hash = keccak256(raw);
    this.mined.push({ hash, from, nonce, block: ++this.head });
    return hash;
  }

  private receiptOf(hash: string): object | null {
    const sent = this.mined.find((sent) => sent.hash === hash);
    if (!sent) return null;
    const { block, from } = sent;
    const place = { blockNumber: toHex(block), blockHash: this.hashOf(block), transactionIndex: "0x0" };
    return { ...place, transactionHash: hash, from, status: "0x1", type: "0x2", logs: [], gasUsed: "0x0" };
  }
}

/** Everything about wallets that a command finds in its context, with keys that were just made up. */
export function moneyOn(url: string, chain: ChainConfig = MAINNET): Pick<OpsContext, "chain" | "client" | "wallets"> {
  const keys = {
    DEPLOYER_PRIVATE_KEY: generatePrivateKey(),
    TEST_INFRA_PRIVATE_KEY: generatePrivateKey(),
    CANARY_PRIVATE_KEY: generatePrivateKey(),
    TEST_MNEMONIC: generateMnemonic(english),
  };
  return { chain, client: createRpc([url]), wallets: readWallets({ ...keys, RPC_URLS_A: [url] }, chain) };
}

/** A log that only keeps the warnings. */
export function warnings(): { readonly log: Log; readonly lines: string[] } {
  const lines: string[] = [];
  const log = { debug() {}, info() {}, warn: (_: unknown, text: string) => void lines.push(text), error() {} };
  return { log: log as unknown as Log, lines };
}
