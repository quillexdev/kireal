"use client";

import { type ComponentType, lazy, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ErrorState } from "@/components/ui/states";
import type { SectionsProps } from "./sections";

type Sections = ComponentType<SectionsProps>;
let known: Sections | null = null;

/** Loads the code of the sections, so that a report that comes after it is shown as a whole. */
export async function loadSections(): Promise<Sections> {
  known ??= (await import("./sections")).Sections;
  return known;
}
const OnServer = lazy(async () => ({ default: await loadSections() }));

const CONTROLS = "a[href], button, input, summary";
/** What somebody has typed, opened and focused in one place goes on in what takes its place. */
function keepUse(from: HTMLElement): (to: HTMLElement) => void {
  // What the page itself has set since then is newer than what the server wrote into the others.
  const typed = [...from.querySelectorAll("input")].map((one) => (one.value === one.defaultValue ? null : one.value));
  const opened = [...from.querySelectorAll("details")].map(({ open }) => open);
  const focus = [...from.querySelectorAll(CONTROLS)].indexOf(document.activeElement as Element);
  return (to) => {
    for (const [i, input] of to.querySelectorAll("input").entries()) {
      const value = typed[i] ?? null;
      if (value === null || value === input.value) continue;
      // React only listens to a value that comes past its own setter.
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    for (const [i, details] of to.querySelectorAll("details").entries()) details.open = opened[i] ?? false;
    to.querySelectorAll<HTMLElement>(CONTROLS)[focus]?.focus({ preventScroll: true });
  };
}

/**
 * The sections of a report. The first HTML has all of them, but hardly anybody uses them in the first moment, so their
 * code only comes when the rest of the page works. Until then, and if it never comes, the server's HTML stays as it is.
 * Suspense would keep it too, but React puts everything after the first 12 KB of a page behind its end, and a script
 * moves it back.
 */
export function SectionsLater(props: SectionsProps) {
  const [{ Part, error }, setState] = useState<{ Part: Sections | null; error?: unknown }>({ Part: known });
  const place = useRef<HTMLDivElement>(null);
  const use = useRef<ReturnType<typeof keepUse>>(null);
  useEffect(() => {
    if (Part || error !== undefined) return;
    const show = (Part: Sections) => {
      if (place.current) use.current = keepUse(place.current);
      setState({ Part });
    };
    loadSections().then(show, (error: unknown) => setState({ Part: null, error }));
  }, [Part, error]);
  useLayoutEffect(() => {
    if (!Part || !place.current) return;
    use.current?.(place.current);
    use.current = null;
  }, [Part]);
  const Shown = Part ?? (typeof window === "undefined" ? OnServer : null);
  // Without HTML from the server, the end of the page stays out of view for this moment.
  const look = error === undefined ? "empty:min-h-dvh" : undefined;
  return (
    <>
      {error !== undefined && (
        <div className="mt-10">
          <ErrorState error={error} onRetry={() => setState({ Part: null })}>
            The rest of this page didn't load completely.
          </ErrorState>
        </div>
      )}
      {Shown ? (
        <div key="part" ref={place} className={look}>
          <Shown {...props} />
        </div>
      ) : (
        <div
          key="html"
          ref={place}
          className={look}
          suppressHydrationWarning
          // biome-ignore lint/security/noDangerouslySetInnerHtml: it's empty, and makes React leave the server's HTML alone
          dangerouslySetInnerHTML={{ __html: "" }}
        />
      )}
    </>
  );
}
