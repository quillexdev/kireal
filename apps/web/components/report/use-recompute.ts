"use client";

import { useState } from "react";
import { getSnapshot, type Report } from "@/lib/api";
import { EngineProblem, recompute } from "@/lib/engine";

export type Recompute =
  | { readonly at: "idle" }
  | { readonly at: "downloading" }
  | { readonly at: "running"; readonly progress: number }
  | { readonly at: "comparing"; readonly progress: 1 }
  /** `computed` is null if the snapshot can't even be read as one. */
  | { readonly at: "match" | "differs"; readonly computed: string | null; readonly ms: number | null }
  | { readonly at: "failed"; readonly error: unknown };

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

/** Computes a report again in this browser, from the same inputs, and compares the hashes. */
export function useRecompute({ hash }: Pick<Report, "hash">): [Recompute, () => void] {
  const [state, setState] = useState<Recompute>({ at: "idle" });
  const start = async () => {
    setState({ at: "downloading" });
    try {
      const snapshot = await getSnapshot(hash);
      setState({ at: "running", progress: 0 });
      const computed = await recompute(snapshot, (progress) => setState({ at: "running", progress })).catch((error) => {
        if (error instanceof EngineProblem) return null;
        throw error;
      });
      setState({ at: "comparing", progress: 1 });
      await frame();
      const isSame = computed?.hash === hash;
      setState({ at: isSame ? "match" : "differs", computed: computed?.hash ?? null, ms: computed?.ms ?? null });
    } catch (error) {
      setState({ at: "failed", error });
    }
  };
  return [state, () => void start()];
}
