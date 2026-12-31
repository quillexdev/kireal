import type { Route } from "next";
import { cookies } from "next/headers";
import { AddressChip } from "@/components/ui/address";
import type { Config } from "@/lib/api";
import { site } from "@/lib/site";
import { THEME_COOKIE, themeFrom } from "@/lib/theme";
import { Mark } from "./logo";
import { PageLink } from "./page-link";
import { ThemeChoice } from "./theme-choice";

const PAGES = [
  ["Security", "/security"],
  ["Status", "/status"],
  ["Verify", "/verify"],
  // Routes with a variable part have no type of their own here.
  ["API", "/docs/api" as Route],
] as const satisfies readonly (readonly [string, Route])[];
const LEGAL = [
  ["Terms", "/terms"],
  ["Privacy", "/privacy"],
] as const satisfies readonly (readonly [string, Route])[];
const LINK = "flex min-h-11 items-center text-muted decoration-1 underline-offset-4 hover:text-ink hover:underline";

/** The contracts stand here as soon as they exist. */
export async function Footer({ config }: { readonly config: Config | null }) {
  const jar = await cookies();
  const { locks, reports, math } = site.contracts;
  return (
    <footer className="mt-auto border-line border-t">
      <div className="sheet py-8 text-15">
        <div className="flex flex-wrap items-center gap-x-6">
          <Mark className="size-6" />
          <nav aria-label="More" className="contents">
            {PAGES.map(([text, href]) => (
              <PageLink key={href} href={href} className={LINK}>
                {text}
              </PageLink>
            ))}
            <a href={site.repoUrl} target="_blank" rel="noreferrer" className={LINK}>
              GitHub
            </a>
            {LEGAL.map(([text, href]) => (
              <PageLink key={href} href={href} className={LINK}>
                {text}
              </PageLink>
            ))}
          </nav>
          <div className="w-full sm:ml-auto sm:w-auto">
            <ThemeChoice initial={themeFrom(jar.get(THEME_COOKIE)?.value)} />
          </div>
        </div>
        {config?.contractsReady && (
          <dl className="mt-4 flex flex-wrap gap-x-8 border-line border-t pt-3 text-13 text-muted">
            {(
              [
                ["Locks contract", locks],
                ["Reports contract", reports],
                ["Math contract", math],
              ] as const
            ).map(([name, address]) => (
              <div key={name} className="flex min-h-11 items-center gap-2">
                <dt>{name}</dt>
                <dd>
                  <AddressChip value={address} what={name} />
                </dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </footer>
  );
}
