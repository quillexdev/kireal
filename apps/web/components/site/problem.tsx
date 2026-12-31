"use client";

import { lookOf } from "@/components/ui/look";

export interface ProblemProps {
  readonly error: Error & { readonly digest?: string };
}

/** A page broke. The reference leads to the server's log. */
export const Problem = ({ error }: ProblemProps) => (
  <div className="sheet py-18 sm:py-30">
    <h1 className="max-w-[20em] text-30 tracking-[-0.015em] sm:text-42">Something went wrong.</h1>
    {error.digest && <p className="mt-4 text-muted">Reference: {error.digest}</p>}
    <div className="mt-8">
      {/* Next.js would only draw the page again, with the same answer or the same missing piece of code. */}
      <button type="button" onClick={() => window.location.reload()} className={lookOf("primary")}>
        Try again
      </button>
    </div>
  </div>
);
