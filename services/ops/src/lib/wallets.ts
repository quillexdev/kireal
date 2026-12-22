import type { ChainConfig } from "@kireal/chain";
import { httpTransport } from "@kireal/chain";
import type { Hex } from "@kireal/engine";
import {
  type Account,
  type Chain,
  createWalletClient,
  defineChain,
  fallback,
  type Transport,
  type WalletClient,
} from "viem";
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts";
import { z } from "zod";

const privateKey = z
  .string()
  .regex(/^0x[0-9a-f]{64}$/)
  .transform((value) => value as Hex);
export const walletVars = {
  DEPLOYER_PRIVATE_KEY: privateKey,
  TEST_INFRA_PRIVATE_KEY: privateKey.optional(),
  TEST_MNEMONIC: z.string().optional(),
  CANARY_PRIVATE_KEY: privateKey.optional(),
};
type WalletEnv = z.output<z.ZodObject<typeof walletVars>> & { readonly RPC_URLS_A: readonly string[] };

export type Wallet = WalletClient<Transport, Chain, Account>;
export interface Wallets {
  readonly treasury: Wallet;
  /** Deploys Uniswap and the test tokens. It doesn't exist in production. */
  readonly testInfra: Wallet | null;
  /** Ten ordinary users. They don't exist in production. */
  readonly tests: readonly Wallet[];
  /** Tries the contracts on mainnet with a small amount. It only exists in production. */
  readonly canary: Wallet | null;
}

const TEST_WALLETS = 10;

export function chainOf(config: ChainConfig, urls: readonly string[]): Chain {
  return defineChain({
    id: config.chainId,
    name: config.chainId === 4663 ? "Robinhood Chain" : "Robinhood Chain Testnet",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [...urls] } },
  });
}

export function readWallets(env: WalletEnv, config: ChainConfig): Wallets {
  const chain = chainOf(config, env.RPC_URLS_A);
  // A transaction isn't repeated by the transport: the sender decides, because it knows the nonce.
  const transport = fallback(env.RPC_URLS_A.map((url) => httpTransport(url, 0)));
  const walletOf = (account: Account): Wallet => createWalletClient({ account, chain, transport });
  const fromKey = (key: Hex | undefined) => (key === undefined ? null : walletOf(privateKeyToAccount(key)));
  const mnemonic = env.TEST_MNEMONIC;
  return {
    treasury: walletOf(privateKeyToAccount(env.DEPLOYER_PRIVATE_KEY)),
    testInfra: fromKey(env.TEST_INFRA_PRIVATE_KEY),
    canary: fromKey(env.CANARY_PRIVATE_KEY),
    tests:
      mnemonic === undefined
        ? []
        : Array.from({ length: TEST_WALLETS }, (_, addressIndex) =>
            walletOf(mnemonicToAccount(mnemonic, { addressIndex })),
          ),
  };
}
