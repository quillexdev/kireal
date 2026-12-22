"use client";

import { type Connector, useConnect, useConnectors } from "wagmi";
import { walletErrorText } from "@/lib/wallet-errors";

/** Wallets that announced themselves. Older ones only leave an object in the window. */
function usable(connectors: readonly Connector[]): readonly Connector[] {
  const known = connectors.filter(({ id }) => id !== "injected");
  return known.length > 0 || !("ethereum" in window) ? known : connectors;
}

/** The wallets of this browser. Choosing one connects it. */
export function Wallets({ onDone }: { readonly onDone: () => void }) {
  const wallets = usable(useConnectors());
  const { mutate: connect, isPending, variables, error } = useConnect({ mutation: { onSuccess: onDone } });

  if (wallets.length === 0) {
    return (
      <div>
        <p className="font-medium">No wallet found.</p>
        <p className="mt-1 text-15 text-muted">
          Install a wallet extension, or open this page in your wallet's browser.
        </p>
      </div>
    );
  }
  return (
    <div>
      <ul className="border-line border-t">
        {wallets.map((wallet) => {
          const isChosen = isPending && variables?.connector === wallet;
          return (
            <li key={wallet.uid} className="border-line border-b">
              <button
                type="button"
                aria-busy={isChosen || undefined}
                onClick={() => connect({ connector: wallet })}
                className="flex min-h-14 w-full items-center gap-3 px-1 text-left hover:bg-bg"
              >
                {wallet.icon ? (
                  // biome-ignore lint/performance/noImgElement: a data URL from the wallet itself, which needs no server
                  <img src={wallet.icon.trim()} alt="" width="28" height="28" className="size-7" />
                ) : (
                  <span aria-hidden="true" className="size-7 border border-line-strong" />
                )}
                <span className="min-w-0 flex-1 truncate">
                  {wallet.id === "injected" ? "Browser wallet" : wallet.name}
                </span>
                {isChosen && <span className="text-15 text-muted">Confirm in your wallet</span>}
              </button>
            </li>
          );
        })}
      </ul>
      {error && (
        <p role="alert" className="mt-4 text-15 text-danger">
          {walletErrorText(error)}
        </p>
      )}
    </div>
  );
}
