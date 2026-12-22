"use client";

import { useSyncExternalStore } from "react";
import { agoText, momentText } from "@/lib/format";

const unixNow = () => Math.floor(Date.now() / 1_000);
let now = unixNow();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
/** One clock for the whole page, which moves every ten seconds. */
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  now = unixNow();
  timer ??= setInterval(() => {
    now = unixNow();
    for (const notify of listeners) notify();
  }, 10_000);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}
export const useNow = () => useSyncExternalStore(subscribe, () => now, unixNow);

/** "2 minutes ago", with the exact time in the tooltip. */
export function Ago({ at, className }: { readonly at: number; readonly className?: string }) {
  const now = useNow();
  return (
    <time
      dateTime={new Date(at * 1_000).toISOString()}
      title={momentText(at)}
      className={className}
      // The server's clock and the browser's may be on either side of a full minute.
      suppressHydrationWarning
    >
      {agoText(at, now)}
    </time>
  );
}
