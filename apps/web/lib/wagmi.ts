import { defineChain } from "viem";
import { createConfig, http } from "wagmi";
import { reconnect } from "wagmi/actions";
import { injected } from "wagmi/connectors/injected";
import { isProduction, networkName, site } from "./site";

// Only the pages about locks and the anchor button load this file.

export const chain = defineChain({
  id: site.chainId,
  name: networkName,
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [site.rpcUrl] } },
  ...(site.explorerUrl && { blockExplorers: { default: { name: "Explorer", url: site.explorerUrl } } }),
  testnet: !isProduction,
});

/** One for the whole site, so the button in the header and the page below it always mean the same wallet. */
export const wagmi = createConfig({
  chains: [chain],
  // Wallets that announce themselves (EIP-6963) are added to this list.
  connectors: [injected()],
  transports: { [chain.id]: http(site.rpcUrl, { retryCount: 2 }) },
  batch: { multicall: false },
});
// Finds the wallet of the last visit. WagmiProvider would do it again every time it's drawn, and until that is over
// nobody counts as connected: buttons would come and go, and lose the focus.
void reconnect(wagmi);

declare module "wagmi" {
  interface Register {
    config: typeof wagmi;
  }
}
