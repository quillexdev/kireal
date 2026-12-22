"use client";

import type { Route } from "next";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { Mark } from "./logo";
import { PageLink } from "./page-link";
import { TokenSearch } from "./token-search";

const WalletButton = dynamic(() => import("@/components/wallet/button").then((module) => module.WalletButton), {
  ssr: false,
  loading: () => <span className="block h-11 w-36" />,
});

const PLACES = [
  { text: "Locks", href: "/locks", within: "/locks" },
  { text: "Labs", href: "/lab/curve", within: "/lab" },
  { text: "Docs", href: "/docs", within: "/docs" },
] as const satisfies readonly { text: string; href: Route; within: string }[];

export function Header() {
  const path = usePathname();
  const isWithin = (place: string) => path === place || path.startsWith(`${place}/`);
  return (
    <header className="border-line border-b">
      <a
        href="#main"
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
        {(path !== "/" || isWithin("/locks")) && (
          <div className="flex w-full items-center gap-3 pt-1 pb-2 md:ml-auto md:w-auto md:py-0">
            {path !== "/" && (
              <div className="min-w-0 flex-1 md:w-80 md:flex-none">
                <TokenSearch />
              </div>
            )}
            {isWithin("/locks") && <WalletButton />}
          </div>
        )}
      </div>
    </header>
  );
}
