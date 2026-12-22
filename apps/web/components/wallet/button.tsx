"use client";

import { AccountButton, ConnectButton, useAccountAddress, WalletScope } from "./connect";

function Inner() {
  const address = useAccountAddress();
  return address ? <AccountButton address={address} /> : <ConnectButton variant="secondary" />;
}

/** The wallet in the header of the pages that need one. */
export const WalletButton = () => (
  <WalletScope>
    <Inner />
  </WalletScope>
);
