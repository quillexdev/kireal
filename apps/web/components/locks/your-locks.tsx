"use client";

import { Section } from "@/components/ui/section";
import { useAccountAddress, WalletScope } from "@/components/wallet/connect";
import { LockList, useLocks } from "./lock-list";

/** The index needs a few seconds for a lock that this wallet has just made or was offered. */
const SHOWN = { limit: 10, everyMs: 12_000 };

/** Both sides of the connected wallet. Without one there is nothing to show. */
export const YourLocks = () => (
  <WalletScope>
    <OfWallet />
  </WalletScope>
);

function OfWallet() {
  const account = useAccountAddress();
  return account && <OfAccount key={account} account={account} />;
}

function OfAccount({ account }: { readonly account: string }) {
  const received = useLocks([{ beneficiary: account }], SHOWN);
  const created = useLocks([{ creator: account }], SHOWN);
  return (
    <Section title="Your locks">
      <h3 className="mb-3 font-medium text-17">You receive</h3>
      <LockList list={received} caption="Locks that release tokens to you" account={account} who="creator">
        <p className="text-15 text-muted">No lock releases tokens to this wallet.</p>
      </LockList>
      <h3 className="mt-10 mb-3 font-medium text-17">You created</h3>
      <LockList list={created} caption="Locks that you created">
        <p className="text-15 text-muted">This wallet hasn't created any locks.</p>
      </LockList>
    </Section>
  );
}
