import { computeReport, type Hex, KirealError, type PoolState, parseSnapshot, route, spotValue } from "@kireal/engine";

// Kireal's engine in the browser. It runs here so that the page stays quick while it computes.

export interface Sale {
  readonly amount: bigint;
  /** What the pools take of it. */
  readonly used: bigint;
  readonly out: bigint;
  /** The amount at the current price. */
  readonly spot: bigint;
}
export interface Reference {
  readonly kind: "pool" | "hook";
  readonly index: number;
}
export type Question =
  | { readonly kind: "recompute"; readonly snapshot: Uint8Array }
  | { readonly kind: "open"; readonly key: string; readonly snapshot: Uint8Array; readonly reference: Reference }
  | { readonly kind: "sell"; readonly key: string; readonly amounts: readonly bigint[] };
export type Answer =
  | { readonly id: number; readonly progress: number }
  | { readonly id: number; readonly value: unknown }
  | { readonly id: number; readonly error: string };
export interface Recomputed {
  readonly hash: Hex;
  readonly result: Uint8Array;
  readonly ms: number;
}

interface Opened {
  readonly pools: readonly PoolState[];
  readonly reference: Pick<PoolState, "sqrtPrice" | "zeroForOne">;
}
const opened = new Map<string, Opened>();

function answer(question: Question, onProgress: (share: number) => void): unknown {
  switch (question.kind) {
    case "recompute": {
      const started = performance.now();
      const { result, hash } = computeReport(question.snapshot, ({ done, total }) => onProgress(done / total));
      return { hash, result, ms: Math.round(performance.now() - started) } satisfies Recomputed;
    }
    case "open": {
      const { pools, hooked } = parseSnapshot(question.snapshot);
      const { kind, index } = question.reference;
      const reference = kind === "pool" ? pools[index] : hooked[index];
      if (!reference) throw new KirealError("BAD_POOLS");
      opened.set(question.key, { pools, reference });
      return null;
    }
    case "sell": {
      const market = opened.get(question.key);
      if (!market) throw new KirealError("BAD_POOLS");
      return question.amounts.map((amount): Sale => {
        const { used, out } = route(market.pools, amount);
        return { amount, used, out, spot: spotValue(market.reference, amount) };
      });
    }
  }
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<Question & { readonly id: number }>) => void) | null;
  postMessage(message: Answer): void;
};
scope.onmessage = ({ data }) => {
  const { id } = data;
  try {
    scope.postMessage({ id, value: answer(data, (progress) => scope.postMessage({ id, progress })) });
  } catch (error) {
    scope.postMessage({ id, error: error instanceof KirealError ? error.code : String(error) });
  }
};
