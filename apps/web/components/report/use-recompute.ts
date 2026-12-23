"use client";

import type { Hex } from "@kireal/engine";
import { useState } from "react";
import { getSnapshot, type Report } from "@/lib/api";
import type { Outcome } from "@/lib/recomputed";

export type Recompute =
  | { readonly at: "idle" }
  | { readonly at: "downloading" }
  | { readonly at: "running"; readonly progress: number }
  | { readonly at: "comparing" }
  /** `computed` is null if the snapshot can't even be read as one. */
  | { readonly at: "done"; readonly outcome: Outcome; readonly computed: Hex | null }
  | { readonly at: "failed"; readonly error: unknown };

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

/** Computes a report again in this browser, from the same inputs, and compares what comes out. */
export function useRecompute(report: Report): [Recompute, () => void] {
  const [state, setState] = useState<Recompute>({ at: "idle" });
  const start = async () => {
    setState({ at: "downloading" });
    try {
      const [{ recompute }, { outcomeOf }, snapshot] = await Promise.all([
        import("@/lib/engine"),
        import("@/lib/recomputed"),
        getSnapshot(report.hash),
      ]);
      setState({ at: "running", progress: 0 });
      const computed = await recompute(snapshot, (progress) => setState({ at: "running", progress }));
      setState({ at: "comparing" });
      await frame();
      setState({ at: "done", outcome: outcomeOf(report, computed), computed: computed.hash ?? null });
    } catch (error) {
      setState({ at: "failed", error });
    }
  };
  return [state, () => void start()];
}
