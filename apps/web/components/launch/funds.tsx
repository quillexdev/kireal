import type { ReactNode } from "react";
import { Amount } from "@/components/ui/amount";
import { CopyTextButton } from "@/components/ui/copy";
import { OutsideIcon } from "@/components/ui/icons";
import { later } from "@/components/ui/later";
import { Facts } from "@/components/ui/section";
import { Notice } from "@/components/ui/states";
import { formatExact } from "@/lib/format";
import { networkName, site } from "@/lib/site";
import { askFor } from "./next-step";

/**
 * Most of the time the page doesn't wait for funds, and needs no code. If somebody left it open until the site has a new
 * version, this file can be gone. Then the address has to do.
 */
const QrCode = later<{ readonly text: string; readonly label: string }>(
  () =>
    import("@/components/ui/qr").then(
      (module) => module.QrCode,
      () => () => null,
    ),
  <div className="size-52 border border-line" />,
);

const FAUCET = "https://faucet.testnet.chain.robinhood.com";
const TESTNET_ETH = { symbol: "testnet ETH", decimals: 18 };
const MAINNET_ID = 4663;

/** A page only ever shows one of these two, and each says in every part which network it means. */
export function TestnetFunds({
  address,
  required,
  balance,
}: {
  readonly address: string;
  readonly required: bigint;
  readonly balance: bigint;
}) {
  return (
    <Funds name="testnet" address={address}>
      {site.env === "staging" && (
        <a
          href={FAUCET}
          target="_blank"
          rel="noreferrer"
          className="link inline-flex min-h-11 items-center gap-1.5 text-15"
        >
          Get testnet ETH from the faucet
          <OutsideIcon className="size-4" />
        </a>
      )}
      <div className="mt-6 basis-full">
        <Facts
          items={[
            ["Network", `${networkName}, chain ID ${site.chainId}`],
            [
              "Needed in total",
              <span key="needed" title={`${formatExact(required, 18)} testnet ETH`}>
                {askFor(required)} testnet ETH
              </span>,
            ],
            [
              "Balance",
              balance === 0n ? "Nothing has arrived yet" : <Amount key="balance" value={balance} unit={TESTNET_ETH} />,
            ],
          ]}
        />
      </div>
    </Funds>
  );
}

export const MainnetFunds = ({ address, required }: { readonly address: string; readonly required: bigint }) => (
  <>
    <div className="mt-6">
      <Notice tone="danger">
        <strong className="font-medium">This uses real funds.</strong> Only send ETH on Robinhood Chain, not on any
        other network.
      </Notice>
    </div>
    <Funds name="mainnet" address={address}>
      <div className="mt-6 basis-full">
        <Facts
          items={[
            ["Network", `Robinhood Chain, chain ID ${MAINNET_ID}`],
            [
              "Needed",
              <span key="needed" title={`${formatExact(required, 18)} ETH`}>
                {askFor(required)} ETH
              </span>,
            ],
          ]}
        />
      </div>
    </Funds>
  </>
);

function Funds({
  name,
  address,
  children,
}: {
  readonly name: "testnet" | "mainnet";
  readonly address: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="mt-8 grid gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,1fr)_13rem]">
      <div className="min-w-0">
        <p className="text-15 text-muted">{name === "testnet" ? "Testnet address" : "Mainnet address"}</p>
        <p className="mt-1 break-all font-mono text-17 sm:text-22">{address}</p>
        <div className="mt-5 flex flex-wrap items-center gap-x-6 gap-y-2">
          <CopyTextButton text={address}>{`Copy ${name} address`}</CopyTextButton>
          {children}
        </div>
      </div>
      <QrCode text={address} label={`QR code of the ${name} address`} />
    </div>
  );
}
