"use client";

import { useMemo, useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("hashchange", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("hashchange", listener);
  };
}

/** Text that fits into a URL without escapes. */
export const pack = (text: string) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(text)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
export function unpack(packed: string): string {
  try {
    const bytes = atob(packed.replace(/-/g, "+").replace(/_/g, "/"));
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bytes, (char) => char.charCodeAt(0)));
  } catch {
    return "";
  }
}

/**
 * What somebody typed, kept in the part of the URL after #. A link carries all of it, and no server ever sees it. Null
 * while the server renders, because it can't know.
 */
export function useUrlState(): [URLSearchParams | null, (values: Readonly<Record<string, string>>) => void] {
  const hash = useSyncExternalStore(
    subscribe,
    () => window.location.hash,
    () => null,
  );
  const values = useMemo(() => (hash === null ? null : new URLSearchParams(hash.slice(1))), [hash]);
  const set = (next: Readonly<Record<string, string>>) => {
    const given = Object.entries(next).filter(([, value]) => value !== "");
    const text = new URLSearchParams(given).toString();
    // This doesn't add a step to the history, so Back leaves the page.
    window.history.replaceState(
      window.history.state,
      "",
      text ? `#${text}` : window.location.pathname + window.location.search,
    );
    for (const notify of listeners) notify();
  };
  return [values, set];
}
