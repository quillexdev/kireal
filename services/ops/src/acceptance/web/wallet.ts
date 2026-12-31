/// <reference lib="dom" />

import type { BrowserContext } from "@playwright/test";
import { type Hex, isAddress, isHex, toHex } from "viem";
import { z } from "zod";
import type { Wallet } from "../../lib/wallets.ts";
import type { Stage } from "./stage.ts";

const hex = z
  .string()
  .refine((text) => isHex(text))
  .transform((text) => text as Hex);
const quantity = hex.transform((text) => BigInt(text)).optional();
const transaction = z.object({
  to: z
    .string()
    .refine((text) => isAddress(text))
    .transform((text) => text as `0x${string}`),
  data: hex.optional(),
  value: quantity,
  gas: quantity,
});

/** An error with the code that a wallet gives (EIP-1193). */
class WalletError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * A wallet extension for tests. Pages find it like any other one (EIP-6963), but it signs here, outside of the browser,
 * so its key never gets there. Its owner agrees to everything at once, unless `declines` is set.
 */
export class TestWallet {
  /** The owner says no to whatever needs a click. */
  declines = false;
  /** What needed a click so far. */
  readonly asked: string[] = [];
  /** The transactions that it has sent, in this order. */
  readonly sent: Hex[] = [];
  private connected = false;
  private context: BrowserContext | null = null;

  constructor(
    private readonly wallet: Wallet,
    private readonly client: Stage["client"],
    /** The network that the wallet is on. */
    private chainId = wallet.chain.id,
  ) {}

  get address(): `0x${string}` {
    return this.wallet.account.address;
  }

  /** Puts the wallet into every page of a browser window that isn't open yet. */
  async addTo(context: BrowserContext): Promise<void> {
    this.context = context;
    await context.exposeBinding("__wallet", async (_, text: string) => {
      const { method, params } = z.object({ method: z.string(), params: z.array(z.unknown()) }).parse(JSON.parse(text));
      try {
        return JSON.stringify({ result: (await this.answer(method, params)) ?? null });
      } catch (error) {
        const {
          code = -32_000,
          data,
          message,
          shortMessage,
        } = error as Partial<WalletError> & {
          readonly data?: unknown;
          readonly shortMessage?: string;
        };
        return JSON.stringify({ error: { code, message: shortMessage ?? message, data } });
      }
    });
    await context.addInitScript(announce);
  }

  private click(method: string): void {
    this.asked.push(method);
    if (this.declines) throw new WalletError(4001, "The user rejected the request.");
  }

  private async answer(method: string, params: readonly unknown[]): Promise<unknown> {
    switch (method) {
      case "eth_accounts":
        return this.connected ? [this.address] : [];
      case "eth_requestAccounts":
        if (!this.connected) this.click(method);
        this.connected = true;
        return [this.address];
      case "wallet_requestPermissions":
        this.click(method);
        this.connected = true;
        return [{ parentCapability: "eth_accounts" }];
      case "wallet_revokePermissions":
        this.connected = false;
        return null;
      case "eth_chainId":
        return toHex(this.chainId);
      case "wallet_switchEthereumChain":
        this.click(method);
        this.chainId = Number(z.object({ chainId: hex }).parse(params[0]).chainId);
        await this.emit("chainChanged", toHex(this.chainId));
        return null;
      case "eth_sendTransaction": {
        this.click(method);
        const { to, data = "0x", value = 0n, gas } = transaction.parse(params[0]);
        const hash = await this.wallet.sendTransaction({ to, data, value, ...(gas === undefined ? {} : { gas }) });
        this.sent.push(hash);
        return hash;
      }
      default:
        // Everything else is a question about the chain.
        return this.client.request({ method, params } as Parameters<Stage["client"]["request"]>[0]);
    }
  }

  private async emit(event: string, value: unknown): Promise<void> {
    for (const page of this.context?.pages() ?? []) {
      await page.evaluate(([name, content]) => dispatchEvent(new CustomEvent(name, { detail: content })), [
        `test-wallet-${event}`,
        value,
      ] as const);
    }
  }
}

/** Runs in every page, before anything else does. */
function announce(): void {
  type Listener = (value: unknown) => void;
  const listeners = new Map<Listener, EventListener>();
  const ask = (window as unknown as { __wallet: (text: string) => Promise<string> }).__wallet;
  const provider = {
    async request({ method, params = [] }: { method: string; params?: unknown }): Promise<unknown> {
      const { result, error } = JSON.parse(await ask(JSON.stringify({ method, params })));
      if (error) throw Object.assign(new Error(error.message), { code: error.code, data: error.data });
      return result;
    },
    on(event: string, listener: Listener) {
      const wrapped = ({ detail }: Event & { detail?: unknown }) => listener(detail);
      listeners.set(listener, wrapped);
      addEventListener(`test-wallet-${event}`, wrapped);
      return provider;
    },
    removeListener(event: string, listener: Listener) {
      const wrapped = listeners.get(listener);
      if (wrapped) removeEventListener(`test-wallet-${event}`, wrapped);
      return provider;
    },
  };
  const info = {
    uuid: "350670db-19fa-4704-a166-e52e178b59d2",
    name: "Test wallet",
    icon: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 8 8'%3E%3Cpath d='M0 0h8v8H0z'/%3E%3C/svg%3E",
    rdns: "test.wallet",
  };
  const detail = Object.freeze({ info: Object.freeze(info), provider });
  const show = () => dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail }));
  addEventListener("eip6963:requestProvider", show);
  show();
}
