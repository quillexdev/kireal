import type {
  HistoryPoint,
  Job,
  Lock,
  LockDetail,
  Report,
  ReportItem,
  Status,
  Token,
  TokenRef,
} from "@kireal/api/schemas";
import type { ApiCode } from "@kireal/engine/errors";
import type { Address, Hex } from "@kireal/engine/types";
import { ApiError } from "./errors";
import { site } from "./site";

export type { HistoryPoint, Job, Lock, LockDetail, Report, ReportItem, Status, Token, TokenRef };
export type Asset = "ETH" | "USDG";
export const ASSETS = { ETH: { symbol: "ETH", decimals: 18 }, USDG: { symbol: "USDG", decimals: 6 } } as const;

export interface Config {
  readonly env: "rehearsal" | "staging" | "production";
  readonly chainId: number;
  readonly contracts: { readonly math: Address; readonly locks: Address; readonly reports: Address };
  readonly uniswap: Readonly<Record<string, Address | null>>;
  /** Kireal's contracts exist. */
  readonly contractsReady: boolean;
  /** People may create locks and anchors. */
  readonly locksOpen: boolean;
  /** When that began, in Unix seconds. Null while it isn't so, or if nobody wrote it down. */
  readonly locksOpenSince: number | null;
  /** New locks aren't offered for now. Existing ones work as before. */
  readonly newLocksPaused: boolean;
  readonly siteOpen: boolean;
  /** What every page says first. `since` is in Unix seconds. */
  readonly notice: { readonly text: string; readonly since: number } | null;
  readonly quotes: readonly { readonly asset: Asset; readonly address: Address; readonly decimals: number }[];
  readonly version: string;
  readonly commit: string;
}
export interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}

async function send(path: string, init: RequestInit = {}): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(`${site.apiUrl}${path}`, init);
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new ApiError("UPSTREAM_UNAVAILABLE", 0, null);
  }
  if (response.ok) return response;
  // A newer API may have codes that this page doesn't know. They get the text for everything else.
  type Said = { error?: { code?: ApiCode; message?: string; requestId?: string } };
  const { error = {} } = ((await response.json().catch(() => null)) ?? {}) as Said;
  const { code = "INTERNAL" } = error;
  const wait = Number(response.headers.get("Retry-After"));
  const { requestId = null, message = null } = error;
  throw new ApiError(code, response.status, requestId, wait > 0 ? wait : null, null, message);
}

/**
 * Pages remember answers themselves (query.ts) and know when one is out of date. The browser would still give out its
 * own copy for up to ten seconds, and somebody who has just anchored a report wouldn't see it.
 */
export async function getJson<T>(path: string, init?: RequestInit): Promise<T> {
  return (await (await send(path, { cache: "no-cache", ...init })).json()) as T;
}

/** The question part of a path, without the values that aren't there. */
const query = (values: Record<string, string | number | null | undefined>) => {
  const given = Object.entries(values).filter(([, value]) => value !== null && value !== undefined && value !== "");
  return given.length === 0 ? "" : `?${new URLSearchParams(given.map(([key, value]) => [key, String(value)]))}`;
};

export interface LockFilter {
  readonly token?: string | null;
  readonly beneficiary?: string | null;
  readonly creator?: string | null;
  readonly limit?: number;
  readonly cursor?: string | null;
}

export const paths = {
  config: () => "/v1/config",
  status: () => "/v1/status",
  launch: () => "/v1/launch",
  search: (q: string) => `/v1/search${query({ q })}`,
  token: (address: string) => `/v1/tokens/${address}`,
  history: (address: string, quote: Asset) => `/v1/tokens/${address}/history${query({ quote })}`,
  reports: (limit: number) => `/v1/reports${query({ limit })}`,
  report: (hash: string) => `/v1/reports/${hash}`,
  snapshot: (hash: string) => `/v1/reports/${hash}/snapshot`,
  locks: (filter: LockFilter = {}) => `/v1/locks${query({ ...filter })}`,
  lock: (id: string) => `/v1/locks/${id}`,
  job: (id: string) => `/v1/jobs/${id}`,
};

/** Asks for a report. Gives the hash of one that is only seconds old, or the ID of the job that makes a new one. */
export const askForReport = (address: string, quote: Asset, signal?: AbortSignal) =>
  getJson<{ hash: Hex } | { jobId: string }>(`/v1/tokens/${address}/reports`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ quote }),
    ...(signal && { signal }),
  });

/** The snapshot's bytes, exactly as they were hashed. */
export async function getSnapshot(hash: string, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  const response = await send(paths.snapshot(hash), signal && { signal });
  return new Uint8Array(await response.arrayBuffer());
}
