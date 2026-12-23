"use client";

import type { Route } from "next";
import { usePathname } from "next/navigation";
import { later } from "@/components/ui/later";
import { Mark } from "./logo";
import { PageLink } from "./page-link";
import { useConfig } from "./providers";
import { TokenSearch } from "./token-search";

const WalletButton = later(
  () => import("@/components/wallet/button").then((module) => module.WalletButton),
  <span className="block h-11 w-36" />,
);

const PLACES = [
  { text: "Locks", href: "/locks", within: "/locks" },
  { text: "Labs", href: "/lab/curve", within: "/lab" },
  { text: "Docs", href: "/docs", within: "/docs" },
] as const satisfies readonly { text: string; href: Route; within: string }[];

export function Header() {
  const path = usePathname();
  const config = useConfig();
  const isWithin = (place: string) => path === place || path.startsWith(`${place}/`);
  const isLocks = isWithin("/locks");
  return (
    <header className="border-line border-b">
      {/* biome-ignore lint/a11y/useValidAnchor: it leads to a part of this page, and does so before the code is there */}
      <a
        href="#main"
        onClick={(event) => {
          // On some pages, the part of the URL after # keeps what somebody typed.
          event.preventDefault();
          document.getElementById("main")?.focus();
        }}
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-10 focus:bg-surface focus:px-4 focus:py-3"
      >
        Skip to content
      </a>
      <div className="sheet flex flex-wrap items-center gap-x-6 py-2 md:flex-nowrap md:gap-x-8 md:py-3">
        <PageLink href="/" className="flex min-h-11 items-center gap-2.5 font-semibold text-22 tracking-tight">
          <Mark />
          Kireal
        </PageLink>
        <nav aria-label="Main" className="-mr-2 ml-auto flex md:mr-0 md:ml-0">
          {PLACES.map(({ text, href, within }) => (
            <PageLink
              key={text}
              href={href}
              aria-current={isWithin(within) ? "page" : undefined}
              className="flex min-h-11 items-center px-2 text-15 text-muted decoration-2 decoration-ink underline-offset-8 hover:text-ink aria-[current]:text-ink aria-[current]:underline sm:px-3"
            >
              {text}
            </PageLink>
          ))}
        </nav>
        {path !== "/" && (
          <div className="flex w-full min-w-0 items-center gap-3 pt-1 pb-2 md:ml-auto md:w-auto md:py-0">
            <div className="min-w-0 flex-1 md:w-[22.5rem] md:flex-initial">
              {/* Next to the wallet's button there's no room for more words on a phone. */}
              <TokenSearch hint={isLocks ? "Find a token" : undefined} />
            </div>
            {/* Nobody needs a wallet as long as the locks are closed. */}
            {isLocks && config?.locksOpen && (
              <div className="shrink-0">
                <WalletButton />
              </div>
            )}
          </div>
        )}
      </div>
    </header>
  );
}
