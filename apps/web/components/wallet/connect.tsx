"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { useConnection, useDisconnect, useSwitchChain, WagmiContext } from "wagmi";
import { isSameChain, useConfig } from "@/components/site/providers";
import { AddressChip } from "@/components/ui/address";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Notice } from "@/components/ui/states";
import { shortHex } from "@/lib/format";
import { networkName, site } from "@/lib/site";
import { wagmi } from "@/lib/wagmi";
import { walletErrorText } from "@/lib/wallet-errors";
import { Wallets } from "./wallets";

/** wagmi asks the chain through this library. The rest of the site has `lib/query.ts` for that. */
const queries = new QueryClient({
  defaultOptions: { queries: { staleTime: 5_000, refetchOnWindowFocus: false, retry: 2 } },
});

/** Everything that talks to a wallet stands in one of these. They all share the same connection. */
export const WalletScope = ({ children }: { readonly children: ReactNode }) => (
  <WagmiContext value={wagmi}>
    <QueryClientProvider client={queries}>{children}</QueryClientProvider>
  </WagmiContext>
);

export function ConnectButton({ variant = "primary" }: { readonly variant?: "primary" | "secondary" }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant={variant} onClick={() => setOpen(true)}>
        Connect wallet
      </Button>
      <Dialog open={open} title="Connect wallet" onClose={() => setOpen(false)}>
        <Wallets onDone={() => setOpen(false)} />
      </Dialog>
    </>
  );
}

export function SwitchNetwork() {
  const { mutate: switchChain, isPending, error } = useSwitchChain();
  return (
    <Notice>
      <p>Switch to {networkName} to continue.</p>
      <div className="mt-3">
        <Button onClick={() => switchChain({ chainId: site.chainId })} busy={isPending}>
          Switch network
        </Button>
      </div>
      {error && (
        <p role="alert" className="mt-2 text-danger">
          {walletErrorText(error)}
        </p>
      )}
    </Notice>
  );
}

/** The connected wallet, and how to leave it. */
export function AccountButton({ address }: { readonly address: string }) {
  const [open, setOpen] = useState(false);
  const { connector, chainId } = useConnection();
  const { mutate: disconnect } = useDisconnect();
  return (
    <>
      <Button onClick={() => setOpen(true)} aria-label={`Wallet ${shortHex(address)}`}>
        <span className="font-mono text-13">{shortHex(address)}</span>
      </Button>
      <Dialog open={open} title="Your wallet" onClose={() => setOpen(false)}>
        <dl className="space-y-3 text-15">
          <div>
            <dt className="text-muted">Address</dt>
            <dd>
              <AddressChip value={address} full />
            </dd>
          </div>
          <div>
            <dt className="text-muted">Wallet</dt>
            <dd>{connector?.name}</dd>
          </div>
          {chainId === site.chainId && (
            <div>
              <dt className="text-muted">Network</dt>
              <dd>{networkName}</dd>
            </div>
          )}
        </dl>
        {chainId !== site.chainId && (
          <div className="mt-4">
            <SwitchNetwork />
          </div>
        )}
        <div className="mt-6">
          <Button
            onClick={() => {
              disconnect();
              setOpen(false);
            }}
          >
            Disconnect
          </Button>
        </div>
      </Dialog>
    </>
  );
}

/** The connected address in lowercase, as everywhere else. Null without a wallet. */
export function useAccountAddress(): `0x${string}` | null {
  const { address, status } = useConnection();
  return status === "connected" && address ? (address.toLowerCase() as `0x${string}`) : null;
}

/** Shows its content only when a transaction could be sent, and otherwise what is missing for that. */
export function WalletGate({
  children,
  prompt,
}: {
  readonly children: (account: `0x${string}`) => ReactNode;
  readonly prompt?: ReactNode;
}) {
  const config = useConfig();
  const account = useAccountAddress();
  const { chainId, status } = useConnection();
  if (config && !isSameChain(config)) {
    return <Notice tone="danger">This site's settings don't match its server. Don't send any funds.</Notice>;
  }
  if (!account) {
    return (
      <div className="flex flex-col items-start gap-3">
        {prompt}
        {status === "reconnecting" ? <span className="block h-11" /> : <ConnectButton />}
      </div>
    );
  }
  if (chainId !== site.chainId) return <SwitchNetwork />;
  return children(account);
}
