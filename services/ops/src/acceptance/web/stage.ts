import type { KirealContracts } from "@kireal/chain";
import type { Address } from "@kireal/engine";
import type { Log } from "@kireal/service-shared/log";
import type { PublicClient } from "viem";
import type { Api } from "../../lib/api.ts";
import type { Wallet } from "../../lib/wallets.ts";

/**
 * Everything that the suites "web" and "content" need from the place where they run. In the `ops` container it comes
 * from `stageOf`. Next to a site that isn't deployed, a script can make its own.
 */
export interface Stage {
  readonly env: "rehearsal" | "staging" | "production";
  /** The website, without a slash at the end. */
  readonly web: string;
  readonly apiUrl: string;
  readonly api: Api;
  /** Headers with which a request counts as Kireal's own, so that the API doesn't limit it. */
  pass(method: string, url: string): Record<string, string>;
  readonly contracts: KirealContracts;
  readonly client: PublicClient;
  readonly log: Log;
  readonly signal: AbortSignal;
  /** The folder for pictures. The suite "web" empties it first. */
  readonly pictures: string;
  /** Values that nobody may ever find in the site's code. */
  readonly secrets: readonly string[];
  /** Null in production, where these suites only read. */
  readonly play: Playground | null;
}

/** Wallets and tokens on a network whose coins have no value. */
export interface Playground {
  /** Lends a wallet that nobody else uses at the same time. It has enough ETH for a few transactions. */
  withWallet<T>(run: (wallet: Wallet) => Promise<T>): Promise<T>;
  /** Makes a token that has pools for ETH and USDG. Nobody has asked for a report of it. */
  newToken(): Promise<Address>;
  /** Gives somebody units of a token that has no pools, in a transaction of `payer`, and returns the token's address. */
  mint(payer: Wallet, to: Address, amount: bigint): Promise<Address>;
}
