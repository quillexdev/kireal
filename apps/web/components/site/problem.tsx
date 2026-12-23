"use client";

import { lookOf } from "@/components/ui/look";

export interface ProblemProps {
  readonly error: Error & { readonly digest?: string };
  readonly reset: () => void;
}

/** A page broke. The reference leads to the server's log. */
export function Problem({ error, reset }: ProblemProps) {
  return (
    <div className="sheet py-18 sm:py-30">
      <h1 className="max-w-[20em] text-30 tracking-[-0.015em] sm:text-42">Something went wrong.</h1>
      {error.digest && <p className="mt-4 text-muted">Reference: {error.digest}</p>}
      <div className="mt-8">
        <button type="button" onClick={reset} className={lookOf("primary")}>
          Try again
        </button>
      </div>
    </div>
  );
}
