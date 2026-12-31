import type { Route } from "next";
import { HeaderSearch, PlaceLink, SkipLink } from "./header-parts";
import { Mark } from "./logo";
import { PageLink } from "./page-link";

const PLACES = [
  { text: "Locks", href: "/locks", within: "/locks" },
  { text: "Labs", href: "/lab/curve", within: "/lab" },
  { text: "Docs", href: "/docs", within: "/docs" },
] as const satisfies readonly { text: string; href: Route; within: string }[];

export const Header = () => (
  <header className="border-line border-b">
    <SkipLink />
    <div className="sheet flex flex-wrap items-center gap-x-6 py-2 md:flex-nowrap md:gap-x-8 md:py-3">
      <PageLink href="/" className="flex min-h-11 items-center gap-2.5 font-semibold text-22 tracking-tight">
        <Mark />
        Kireal
      </PageLink>
      <nav aria-label="Main" className="-mr-2 ml-auto flex md:mr-0 md:ml-0">
        {PLACES.map(({ text, href, within }) => (
          <PlaceLink
            key={text}
            href={href}
            within={within}
            className="flex min-h-11 items-center px-2 text-15 text-muted decoration-2 decoration-ink underline-offset-8 hover:text-ink aria-[current]:text-ink aria-[current]:underline sm:px-3"
          >
            {text}
          </PlaceLink>
        ))}
      </nav>
      <HeaderSearch />
    </div>
  </header>
);
