import {
  computeReport,
  type EngineCode,
  type Hex,
  isEngineCode,
  KirealError,
  type PoolState,
  parseResult,
  parseSnapshot,
  type ReportView,
  route,
  spotValue,
  viewOf,
} from "@kireal/engine";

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
/** What the engine makes of a snapshot: its report, or the reason why it can't read the file. */
export type Computed =
  | { readonly hash: Hex; readonly view: ReportView; readonly code?: never }
  | { readonly code: EngineCode; readonly hash?: never; readonly view?: never };

interface Opened {
  readonly pools: readonly PoolState[];
  readonly reference: Pick<PoolState, "sqrtPrice" | "zeroForOne">;
}
const opened = new Map<string, Opened>();

function compute(snapshot: Uint8Array, onProgress: (share: number) => void): Computed {
  try {
    const { result, hash } = computeReport(snapshot, ({ done, total }) => onProgress(done / total));
    return { hash, view: viewOf(parseSnapshot(snapshot), parseResult(result)) };
  } catch (error) {
    if (error instanceof KirealError && isEngineCode(error.code)) return { code: error.code };
    throw error;
  }
}

function answer(question: Question, onProgress: (share: number) => void): unknown {
  switch (question.kind) {
    case "recompute":
      return compute(question.snapshot, onProgress);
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
