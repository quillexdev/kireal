"use client";

import { type ReactNode, useSyncExternalStore } from "react";
import { CheckIcon, CrossIcon } from "./icons";

interface Toast {
  readonly id: number;
  readonly text: string;
  readonly link: ReactNode;
}
let toasts: readonly Toast[] = [];
let count = 0;
const listeners = new Set<() => void>();
const NONE: readonly Toast[] = [];

function change(next: readonly Toast[]): void {
  toasts = next;
  for (const notify of listeners) notify();
}
const close = (id: number) => change(toasts.filter((toast) => toast.id !== id));

/** Says that something worked, in the words of the button that started it. */
export function toast(text: string, link: ReactNode = null): void {
  const id = ++count;
  change([...toasts.slice(-2), { id, text, link }]);
  setTimeout(() => close(id), 8_000);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function Toasts() {
  const shown = useSyncExternalStore(
    subscribe,
    () => toasts,
    () => NONE,
  );
  return (
    <div role="status" className="pointer-events-none fixed inset-x-4 bottom-4 z-20 flex flex-col items-end gap-2">
      {shown.map(({ id, text, link }) => (
        <div
          key={id}
          className="pointer-events-auto flex w-full max-w-md items-center gap-3 border border-ink bg-surface pl-4 text-15 shadow-raised"
        >
          <CheckIcon className="shrink-0 text-ok" />
          <p className="min-w-0 flex-1 py-3">
            {text} {link}
          </p>
          <button
            type="button"
            aria-label="Close"
            onClick={() => close(id)}
            className="flex size-11 shrink-0 items-center justify-center text-muted hover:text-ink"
          >
            <CrossIcon />
          </button>
        </div>
      ))}
    </div>
  );
}
