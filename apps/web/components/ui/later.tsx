"use client";

import { type ComponentType, type ReactNode, useEffect, useState } from "react";

/**
 * A part of a page that doesn't exist on the server, and whose code only comes when the part is drawn for the first
 * time. Until then there's `waiting`, which may look at the same props. It does what `next/dynamic` does without `ssr`,
 * but that would be a kilobyte in every page.
 */
export function later<Props extends object>(
  load: () => Promise<ComponentType<Props>>,
  waiting: ReactNode | ((props: Props) => ReactNode) = null,
): ComponentType<Props> {
  let known: ComponentType<Props> | null = null;
  // biome-ignore lint/correctness/noComponentHookFactories: like React's own lazy(), it's only called outside of components
  return function Later(props: Props) {
    const [state, setState] = useState<{ Part: ComponentType<Props> | null; error?: unknown }>({ Part: known });
    useEffect(() => {
      const show = (Part: ComponentType<Props>) => {
        known = Part;
        setState((now) => (now.Part ? now : { Part }));
      };
      // It can also have come between the first drawing and this moment, for another place on the page.
      if (known) show(known);
      else load().then(show, (error: unknown) => setState({ Part: null, error }));
    }, []);
    // The page around it says so, and offers to try again.
    if (state.error) throw state.error;
    if (state.Part) return <state.Part {...props} />;
    return typeof waiting === "function" ? waiting(props) : waiting;
  };
}
