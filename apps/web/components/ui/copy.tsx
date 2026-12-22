"use client";

import { useEffect, useState } from "react";
import { Button } from "./button";
import { CheckIcon, CopyIcon } from "./icons";

/** Whether something was copied a moment ago. */
export function useCopy(): [boolean, (text: string) => void] {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2_000);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = (text: string) => {
    navigator.clipboard.writeText(text).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  };
  return [copied, copy];
}

/** A small button next to what it copies. `what` completes "Copy …". */
export function CopyButton({ text, what }: { readonly text: string; readonly what: string }) {
  const [copied, copy] = useCopy();
  return (
    <button
      type="button"
      onClick={() => copy(text)}
      className="-my-3 inline-flex size-11 shrink-0 items-center justify-center text-muted hover:text-ink"
      aria-label={`Copy ${what}`}
    >
      {copied ? <CheckIcon className="text-ok" /> : <CopyIcon />}
      <span role="status" className="sr-only">
        {copied ? "Copied" : ""}
      </span>
    </button>
  );
}

/** A button whose words turn into "Copied" for a moment. */
export function CopyTextButton({ text, children }: { readonly text: string; readonly children: string }) {
  const [copied, copy] = useCopy();
  return (
    <Button onClick={() => copy(text)}>
      {copied ? <CheckIcon className="text-ok" /> : <CopyIcon />}
      <span aria-live="polite">{copied ? "Copied" : children}</span>
    </Button>
  );
}
