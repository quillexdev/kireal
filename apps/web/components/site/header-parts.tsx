"use client";

import { usePathname } from "next/navigation";
import type { ComponentProps } from "react";
import { later } from "@/components/ui/later";
import { PageLink } from "./page-link";
import { useConfig, useSiteOpen } from "./providers";
import { TokenSearch } from "./token-search";

// The parts of the header that change in the browser. The server draws the rest, so no page needs scripts for it.

const WalletButton = later(
  () => import("@/components/wallet/button").then((module) => module.WalletButton),
  <span className="block h-11 w-36" />,
);
const isWithin = (path: string, place: string) => path === place || path.startsWith(`${place}/`);

/** For the keyboard: the way past the header. */
export const SkipLink = () => (
  // biome-ignore lint/a11y/useValidAnchor: it leads to a part of this page, and does so before the code is there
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
);

/** A link that shows whether one of its pages is open. */
export function PlaceLink({ within, ...link }: ComponentProps<typeof PageLink> & { readonly within: string }) {
  return <PageLink aria-current={isWithin(usePathname(), within) ? "page" : undefined} {...link} />;
}

/** The first page has its own search. A closed site has no pages about tokens. */
export function HeaderSearch() {
  const path = usePathname();
  const config = useConfig();
  const isOpen = useSiteOpen();
  const isLocks = isWithin(path, "/locks");
  if (path === "/" || isOpen === false) return null;
  return (
    <div className="flex w-full min-w-0 items-center gap-3 pt-1 pb-2 md:ml-auto md:w-auto md:py-0">
      <div className="min-h-11 min-w-0 flex-1 md:w-[22.5rem] md:flex-initial">
        {/* Next to the wallet's button there's no room for more words on a phone. */}
        {isOpen && <TokenSearch hint={isLocks ? "Find a token" : undefined} />}
      </div>
      {/* Nobody needs a wallet as long as the locks are closed. */}
      {isLocks && config?.locksOpen && (
        <div className="shrink-0">
          <WalletButton />
        </div>
      )}
    </div>
  );
}
