import type { Address, Hex } from "@kireal/engine";
import type { Route } from "next";
import { PageLink } from "@/components/site/page-link";
import { AddressChip } from "@/components/ui/address";
import { CopyButton } from "@/components/ui/copy";
import { countText, dayText, momentText } from "@/lib/format";

// What a report or a file is about, in the lists of facts of this page.

interface TokenTextProps {
  readonly address: string;
  /** Null if the token has none, or if Kireal doesn't know it. */
  readonly symbol: string | null;
  readonly what?: string;
}

/** A token's symbol is whatever its maker wrote, so the address always stands next to it. */
export const TokenText = ({ address, symbol, what = "token address" }: TokenTextProps) => (
  <span className="flex min-w-0 flex-wrap items-center gap-x-2">
    {symbol && <bdi className="min-w-0">{symbol}</bdi>}
    <AddressChip value={address} what={what} place="token" />
  </span>
);

/** What a token is sold for. In a snapshot, the zero address stands for ETH. */
export const AssetText = ({ address, symbol }: TokenTextProps) =>
  /^0x0+$/.test(address) ? "ETH" : <TokenText address={address} symbol={symbol} what="asset address" />;

export const blockText = (block: number, time: number) => `${countText(block)}, ${momentText(time)}`;

export const Anchored = ({ by, at }: { readonly by: Address; readonly at: number }) => (
  <span className="flex flex-wrap items-center">
    <span>
      Anchored {dayText(at)} by <AddressChip value={by} what="account" copy={false} />.
    </span>
    <CopyButton text={by} what="account" />
  </span>
);

export const OpenReport = ({ hash }: { readonly hash: Hex }) => (
  <PageLink href={`/r/${hash}` as Route} className="link mt-3 inline-flex min-h-11 items-center">
    Open the report
  </PageLink>
);
