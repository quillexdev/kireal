"use client";

import { WarningIcon } from "@/components/ui/icons";
import { momentText } from "@/lib/format";
import { useConfig } from "./providers";

/** What Kireal has to tell everybody right now, such as a mistake that it found. It's plain text, whatever it says. */
export function SiteNotice() {
  const notice = useConfig()?.notice;
  return (
    // It's always here, because a text that comes together with its region isn't read out.
    <div role="status">
      {notice && (
        <div className="border-warn border-b-2 bg-surface">
          <div className="sheet flex gap-3 py-3 text-15">
            <WarningIcon className="mt-0.5 shrink-0 text-warn" />
            <div className="min-w-0 flex-1 md:flex md:items-baseline md:justify-between md:gap-12">
              <p className="measure">{notice.text}</p>
              <p className="shrink-0 text-13 text-muted">Posted {momentText(notice.since)}</p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
