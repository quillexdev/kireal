"use client";

import { usePathname } from "next/navigation";
import { useMemo, useSyncExternalStore } from "react";

/** Safari refuses more than 100 changes of the URL in 30 seconds, so it only changes when somebody stops typing. */
const PAUSE_MS = 400;

const listeners = new Set<() => void>();
/** What will stand after # as soon as the pause is over. Null while the URL is up to date. */
let waiting: string | null = null;
/** The page where somebody typed it. */
let page = "";
let timer: ReturnType<typeof setTimeout> | undefined;

function write() {
  clearTimeout(timer);
  if (waiting === null) return;
  const { pathname, search } = window.location;
  // The next page already has its URL a moment before this one is gone.
  if (pathname === page) {
    // This doesn't add a step to the history, so Back leaves the page.
    window.history.replaceState(window.history.state, "", waiting ? `#${waiting}` : pathname + search);
  }
  waiting = null;
}
/** Somebody followed a link or edited the URL, which counts more than what was typed before. */
function forget() {
  clearTimeout(timer);
  waiting = null;
  for (const notify of listeners) notify();
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    window.addEventListener("hashchange", forget);
    window.addEventListener("pagehide", write);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    window.removeEventListener("hashchange", forget);
    window.removeEventListener("pagehide", write);
    // An error can take the page away right after a key was pressed, and "Try again" brings it back from its URL.
    write();
  };
}

/** Text that fits into a URL without escapes. */
export const pack = (text: string) =>
  btoa(Array.from(new TextEncoder().encode(text), (byte) => String.fromCharCode(byte)).join(""))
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

/** The part of a URL after #. Empty values are left out. */
export const hashOf = (values: Readonly<Record<string, string>>) =>
  new URLSearchParams(Object.entries(values).filter(([, value]) => value !== "")).toString();

/**
 * What somebody typed, kept in the part of the URL after #. A link carries all of it, and no server ever sees it. Null
 * while the server renders, because it can't know. A change that can't wait for the pause is written at once.
 */
export function useUrlState(): [
  URLSearchParams | null,
  (values: Readonly<Record<string, string>>, isUrgent?: boolean) => void,
] {
  const hash = useSyncExternalStore(
    subscribe,
    () => waiting ?? window.location.hash.slice(1),
    () => null,
  );
  const values = useMemo(() => (hash === null ? null : new URLSearchParams(hash)), [hash]);
  const path = usePathname();
  const set = (next: Readonly<Record<string, string>>, isUrgent = false) => {
    // Something can still come in for a page that somebody has left.
    if (window.location.pathname !== path) return;
    page = path;
    waiting = hashOf(next);
    clearTimeout(timer);
    if (isUrgent) write();
    else timer = setTimeout(write, PAUSE_MS);
    for (const notify of listeners) notify();
  };
  return [values, set];
}
