import type { Address } from "@kireal/engine";

// Next.js puts these variables into the browser's code when it builds, so each one has to be written out here.

const needed = (name: string, value: string | undefined): string => {
  if (!value) throw new Error(`The variable ${name} is missing`);
  return value;
};
const address = (name: string, value: string | undefined): Address => {
  const text = needed(name, value).toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(text)) throw new Error(`The variable ${name} isn't an address`);
  return text as Address;
};
const url = (name: string, value: string | undefined): string => needed(name, value).replace(/\/+$/, "");

export type SiteEnv = "rehearsal" | "staging" | "production";
const env = needed("NEXT_PUBLIC_APP_ENV", process.env.NEXT_PUBLIC_APP_ENV) as SiteEnv;
if (!["rehearsal", "staging", "production"].includes(env)) throw new Error("NEXT_PUBLIC_APP_ENV isn't valid");
const walletConnectId = process.env.NEXT_PUBLIC_WC_PROJECT_ID || null;

export const site = {
  env,
  chainId: Number(needed("NEXT_PUBLIC_CHAIN_ID", process.env.NEXT_PUBLIC_CHAIN_ID)),
  url: url("NEXT_PUBLIC_SITE_URL", process.env.NEXT_PUBLIC_SITE_URL),
  apiUrl: url("NEXT_PUBLIC_API_URL", process.env.NEXT_PUBLIC_API_URL),
  rpcUrl: url("NEXT_PUBLIC_RPC_URL", process.env.NEXT_PUBLIC_RPC_URL),
  /** The private chain has no explorer. */
  explorerUrl: process.env.NEXT_PUBLIC_EXPLORER_URL?.replace(/\/+$/, "") || null,
  repoUrl: url("NEXT_PUBLIC_REPO_URL", process.env.NEXT_PUBLIC_REPO_URL),
  contracts: {
    math: address("NEXT_PUBLIC_MATH_ADDRESS", process.env.NEXT_PUBLIC_MATH_ADDRESS),
    locks: address("NEXT_PUBLIC_LOCKS_ADDRESS", process.env.NEXT_PUBLIC_LOCKS_ADDRESS),
    reports: address("NEXT_PUBLIC_REPORTS_ADDRESS", process.env.NEXT_PUBLIC_REPORTS_ADDRESS),
  },
  walletConnectId,
  /** What WalletConnect talks to, if it's switched on. */
  walletRelays: walletConnectId
    ? ["wss://relay.walletconnect.com", "wss://relay.walletconnect.org", "https://*.walletconnect.com", "https://*.walletconnect.org"]
    : [],
} as const;

export const isProduction = env === "production";
export const networkName = isProduction ? "Robinhood Chain" : "Robinhood Chain Testnet";

type Place = "address" | "tx" | "block" | "token";
/** A page of the block explorer, or null where there is none. */
export const explorer = (place: Place, id: string): string | null =>
  site.explorerUrl && `${site.explorerUrl}/${place}/${id}`;
