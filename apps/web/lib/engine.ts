import type { Answer, Question, Recomputed, Reference, Sale } from "@/workers/engine.worker";

export type { Recomputed, Sale };

interface Pending {
  readonly resolve: (value: never) => void;
  readonly reject: (error: Error) => void;
  readonly onProgress: ((share: number) => void) | undefined;
}
let worker: Worker | null = null;
let count = 0;
const pending = new Map<number, Pending>();

/** The engine refused its input, or couldn't run at all. */
export class EngineProblem extends Error {}

function start(): Worker {
  const started = new Worker(new URL("../workers/engine.worker.ts", import.meta.url), { type: "module" });
  started.onmessage = ({ data }: MessageEvent<Answer>) => {
    const call = pending.get(data.id);
    if (!call) return;
    if ("progress" in data) return call.onProgress?.(data.progress);
    pending.delete(data.id);
    if ("error" in data) call.reject(new EngineProblem(data.error));
    else call.resolve(data.value as never);
  };
  started.onerror = () => {
    for (const { reject } of pending.values()) reject(new EngineProblem("The engine stopped"));
    pending.clear();
    started.terminate();
    if (worker === started) worker = null;
  };
  return started;
}

function ask<T>(question: Question, onProgress?: (share: number) => void): Promise<T> {
  worker ??= start();
  const id = ++count;
  const answer = new Promise<T>((resolve, reject) => pending.set(id, { resolve, reject, onProgress }));
  worker.postMessage({ ...question, id });
  return answer;
}

/** Computes a report from its snapshot, exactly as Kireal did. */
export const recompute = (snapshot: Uint8Array, onProgress: (share: number) => void) =>
  ask<Recomputed>({ kind: "recompute", snapshot }, onProgress);

/** Gets the pools of a snapshot ready for `sell`. */
export const openPools = (key: string, snapshot: Uint8Array, reference: Reference) =>
  ask<null>({ kind: "open", key, snapshot, reference });
export const sell = (key: string, amounts: readonly bigint[]) => ask<Sale[]>({ kind: "sell", key, amounts });
