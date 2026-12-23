import type { ReactNode } from "react";
import { CheckIcon, CrossIcon } from "@/components/ui/icons";
import { site } from "@/lib/site";

/** The one thing that somebody came to this page for. */
export function Answer({ isMatch, children }: { readonly isMatch: boolean; readonly children: ReactNode }) {
  const Icon = isMatch ? CheckIcon : CrossIcon;
  return (
    <div role="status">
      <p
        className={`flex items-center gap-3 font-medium text-30 tracking-[-0.015em] sm:text-42 ${isMatch ? "text-ok" : "text-danger"}`}
      >
        <Icon className="size-8 shrink-0 sm:size-10" />
        {isMatch ? "Match" : "No match"}
      </p>
      <p className="mt-2 max-w-[40em] text-17 sm:text-22">{children}</p>
    </div>
  );
}

/** Leads to a new issue about a report that isn't what it should be. */
export const IssueLink = ({ title, children }: { readonly title: string; readonly children: string }) => (
  <a
    href={`${site.repoUrl}/issues/new?${new URLSearchParams({ title })}`}
    target="_blank"
    rel="noreferrer"
    className="link inline-flex min-h-11 items-center"
  >
    {children}
  </a>
);
