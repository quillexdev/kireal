"use client";

import { isSameChain, useConfig } from "@/components/site/providers";
import { AddressChip } from "@/components/ui/address";
import { Facts } from "@/components/ui/section";
import { Notice } from "@/components/ui/states";
import { explorer, isProduction, networkName, site } from "@/lib/site";

const KIREAL = [
  ["KirealLocks", site.contracts.locks, "Holds locked tokens and releases them on their schedules."],
  ["KirealReports", site.contracts.reports, "Notes which reports existed, when, and who said so."],
  ["KirealMath", site.contracts.math, "Has the formulas behind the reports, for anyone to call."],
] as const;

/** Where people can read the source of a contract. Not every block explorer shows it, so there's a second place. */
function sourcesOf(address: string): readonly (readonly [string, string])[] {
  const page = explorer("address", address);
  return [
    ...(page ? [["Source code in the block explorer", `${page}?tab=contract`] as const] : []),
    // Nobody can look into the private chain from outside.
    ...(site.env === "rehearsal"
      ? []
      : [["Source code on Sourcify", `https://repo.sourcify.dev/${site.chainId}/${address}`] as const]),
  ];
}

/** Where Kireal's contracts are. They only count as live once the API has found them on the chain. */
export function KirealContracts() {
  const config = useConfig();
  const isLive = config?.contractsReady && isSameChain(config);
  return (
    <>
      <p className="measure mt-4 first:mt-0">
        {isLive
          ? `These contracts are live on ${networkName}.`
          : config
            ? `These contracts aren't on ${networkName} yet. Their addresses are fixed already, because they follow from the account that will create them.`
            : `Kireal's API hasn't answered yet, so this page can't say whether these contracts are live on ${networkName}.`}
      </p>
      <div className="mt-5">
        <Facts
          items={KIREAL.map(([name, address, text]) => [
            name,
            <div key={name}>
              <p>{text}</p>
              <AddressChip value={address} what={`the address of ${name}`} full />
              {isLive && (
                <p className="flex flex-wrap gap-x-6">
                  {sourcesOf(address).map(([words, href]) => (
                    <a
                      key={words}
                      href={href}
                      target="_blank"
                      rel="noreferrer"
                      className="link inline-flex min-h-11 items-center"
                    >
                      {words}
                      <span className="sr-only"> for {name}</span>
                    </a>
                  ))}
                </p>
              )}
            </div>,
          ])}
        />
      </div>
      <div className="mt-6">
        <Notice>Never send tokens to these addresses. Whatever arrives there without a lock is lost.</Notice>
      </div>
    </>
  );
}

const OTHERS = [
  ["UniswapV3Factory", "v3Factory", "Knows every v3 pool."],
  ["PoolManager", "poolManager", "Holds every v4 pool. Kireal reads the state of the pools straight from here."],
  ["QuoterV2", "v3Quoter", "Says what a sale in a v3 pool would pay."],
  ["V4Quoter", "v4Quoter", "Says what a sale in a v4 pool would pay."],
  ["StateView", "stateView", "Shows the state of v4 pools in a handy form, if you want to look at it yourself."],
  ["UniswapInterfaceMulticall", "multicall", "Answers many questions in one request."],
  ["UniswapV2Factory", "v2Factory", "Only used to see whether a token also has a v2 pair."],
  ["WETH", "weth", "ETH in the form of a token."],
  ["USDG", "usdg", "The dollar token that some pools pay with."],
] as const;

/** The contracts of others that every report needs, as the API uses them. */
export function UniswapContracts() {
  const config = useConfig();
  if (!config) {
    return (
      <p className="measure mt-4">
        This list comes from Kireal's API, which hasn't answered yet. It appears here as soon as it does.
      </p>
    );
  }
  return (
    <>
      <p className="measure mt-4">
        {isProduction ? (
          <>
            Apart from the two tokens at the end, these are contracts that{" "}
            <a
              href="https://github.com/Uniswap/contracts/blob/main/deployments/4663.md"
              target="_blank"
              rel="noreferrer"
              className="link"
            >
              Uniswap lists
            </a>{" "}
            for Robinhood Chain.
          </>
        ) : (
          "Uniswap isn't on this test network. For testing, Kireal put copies of its contracts there."
        )}
      </p>
      <div className="mt-5">
        <Facts
          items={OTHERS.map(([name, key, text]) => {
            const address = config.uniswap[key];
            if (!address) return null;
            return [
              name,
              <div key={name}>
                <p>{text}</p>
                <AddressChip value={address} what={`the address of ${name}`} full />
              </div>,
            ];
          })}
        />
      </div>
    </>
  );
}
