"use client";

import type { ReactNode } from "react";
import { useLive } from "@/components/status/use-live";
import { Button } from "@/components/ui/button";
import { type Config, getJson, paths } from "@/lib/api";
import { AlwaysOpen } from "./always-open";

const ask = (signal: AbortSignal) => getJson<Config>(paths.config(), { signal });

/** Stands in for a page while nobody knows whether the site is open. It shares its question with the whole site. */
export function NobodyKnows({ waiting }: { readonly waiting: ReactNode }) {
  const { trouble, isAsking, askAgain } = useLive("config", ask, { everyMs: 30_000, initial: null });
  if (!trouble) return waiting;
  return (
    <div className="sheet py-18 sm:py-30">
      <div role="alert">
        <h1 className="max-w-[20em] text-30 tracking-[-0.015em] sm:text-42">{trouble}</h1>
        <p className="measure mt-4 text-17 text-muted sm:text-22">
          This page keeps asking, and opens as soon as there's an answer.
        </p>
      </div>
      <div className="mt-8 flex flex-wrap gap-3">
        <Button variant="primary" onClick={askAgain} busy={isAsking}>
          Try again
        </Button>
        <AlwaysOpen />
      </div>
    </div>
  );
}
