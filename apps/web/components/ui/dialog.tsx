"use client";

import { type ReactNode, useEffect, useId, useRef } from "react";
import { CrossIcon } from "./icons";

interface DialogProps {
  readonly open: boolean;
  readonly title: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

/** The browser's own dialog. It keeps the focus inside, closes with Escape, and gives the focus back. */
export function Dialog({ open, title, onClose, children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (open && dialog && !dialog.open) dialog.showModal();
    if (!open && dialog?.open) dialog.close();
  }, [open]);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape already closes a dialog, and this is for the mouse
    <dialog
      ref={ref}
      aria-labelledby={id}
      onClose={onClose}
      onClick={(event) => event.target === event.currentTarget && onClose()}
      className="m-auto w-[min(30rem,calc(100vw-2rem))] border border-ink bg-surface p-0 text-ink shadow-raised backdrop:bg-ink/40"
    >
      <div className="p-6">
        <div className="mb-4 flex items-start justify-between gap-4">
          <h2 id={id} className="text-22">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="-m-3 flex size-11 shrink-0 items-center justify-center text-muted hover:text-ink"
          >
            <CrossIcon />
          </button>
        </div>
        {open && children}
      </div>
    </dialog>
  );
}
