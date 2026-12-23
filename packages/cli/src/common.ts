import type { KirealContracts, QuoteAsset, UniswapContracts, V4Pool } from "@kireal/chain";
import type { Address, Hex } from "@kireal/engine";

/** Where a command writes. Tests pass their own. */
export interface Output {
  out(text: string): void;
  err(text: string): void;
}

/** The exit codes that don't come from the file format, which has 2 to 4. */
export const EXIT = {
  ok: 0,
  /** Something isn't the same, or there is nothing to compute. */
  different: 1,
  usage: 64,
  /** A node or Kireal's API couldn't answer, so nothing is known. */
  unavailable: 69,
} as const;

/** Ends a command with a sentence and an exit code. */
export class Stop extends Error {
  readonly exitCode: number;

  constructor(message: string, exitCode: number, cause?: unknown) {
    super(message, { cause });
    this.exitCode = exitCode;
  }
}
/** A mistake in how a command was called. The usage text is printed after it. */
export const misused = (message: string) => new Stop(message, EXIT.usage);

/** Splits "--name value" pairs from the other arguments. */
export function readOptions<N extends string>(argv: readonly string[], names: readonly N[]) {
  const options: { [name in N]?: string } = {};
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i] ?? "";
    if (!word.startsWith("--")) {
      rest.push(word);
      continue;
    }
    const name = names.find((known) => word === `--${known}`);
    const value = argv[++i];
    if (name === undefined || value === undefined) throw misused(`Unknown or incomplete option ${word}`);
    options[name] = value;
  }
  return { options, rest };
}

const isWord = (text: string): text is Hex => /^0x[0-9a-fA-F]{64}$/.test(text);
/** The hash of a report, or null if it's something else. */
export const readHash = (text: string) => (isWord(text) ? (text.toLowerCase() as Hex) : null);

/** The address of a node or an API. */
export function readUrl(text: string): string {
  if (/^https?:\/\//i.test(text) && URL.canParse(text)) return text;
  throw misused(`"${text}" isn't a web address. It has to start with https:// or http://`);
}

export const KIREAL_API = "https://kireal-api.up.railway.app";
const API_TIMEOUT_MS = 30_000;

/** The parts of the API's answers that the commands use. */
export interface PublishedReport {
  readonly hash: Hex;
  readonly blockHash: Hex;
  readonly blockNumber: string;
  readonly v4Pools: readonly V4Pool[];
}
export interface ApiConfig {
  readonly chainId: number;
  readonly contracts: KirealContracts;
  readonly uniswap: UniswapContracts;
}

/** Kireal's API. A thing that doesn't exist there is null. */
export class Api {
  readonly url: string;

  /** Without a URL, it's the one in KIREAL_API_URL, or that of the site. */
  constructor(url: string | undefined) {
    this.url = readUrl(url ?? process.env.KIREAL_API_URL ?? KIREAL_API).replace(/\/+$/, "");
  }

  snapshot(hash: Hex): Promise<Uint8Array | null> {
    return this.get(`/v1/reports/${hash}/snapshot`, async (response) => new Uint8Array(await response.arrayBuffer()));
  }

  report(hash: Hex): Promise<PublishedReport | null> {
    return this.json<PublishedReport>(`/v1/reports/${hash}`, ({ blockHash, v4Pools }) => {
      return typeof blockHash === "string" && Array.isArray(v4Pools);
    });
  }

  async config(): Promise<ApiConfig> {
    const known = ({ chainId, contracts, uniswap }: Partial<ApiConfig>) => {
      return typeof chainId === "number" && !!contracts?.locks && !!uniswap?.poolManager;
    };
    return (await this.json<ApiConfig>("/v1/config", known)) ?? this.strange();
  }

  /** The newest report about selling a token for one asset. */
  async newest(token: Address, quote: QuoteAsset): Promise<PublishedReport | null> {
    type Known = { readonly reports: Readonly<Record<QuoteAsset, PublishedReport | null>> };
    const found = await this.json<Known>(`/v1/tokens/${token}`, ({ reports }) => !!reports);
    return found?.reports[quote] ?? null;
  }

  /** The IDs of a token's locks. */
  async locks(token: Address): Promise<bigint[]> {
    type Page = { readonly items: readonly { readonly id: string }[]; readonly nextCursor: string | null };
    const ids: bigint[] = [];
    for (let cursor: string | null = ""; cursor !== null; ) {
      const query = new URLSearchParams({ token, limit: "100", ...(cursor && { cursor }) });
      const page: Page | null = await this.json<Page>(`/v1/locks?${query}`, ({ items }) => Array.isArray(items));
      ids.push(...(page?.items ?? []).map(({ id }) => BigInt(id)));
      cursor = page?.nextCursor ?? null;
    }
    return ids;
  }

  private json<T>(path: string, isRight: (answer: Partial<T>) => boolean): Promise<T | null> {
    return this.get(path, async (response) => {
      const answer = (await response.json().catch(() => null)) as T | null;
      return answer !== null && typeof answer === "object" && isRight(answer) ? answer : this.strange();
    });
  }

  private async get<T>(path: string, read: (response: Response) => Promise<T>): Promise<T | null> {
    try {
      const response = await fetch(`${this.url}${path}`, { signal: AbortSignal.timeout(API_TIMEOUT_MS) });
      if (response.ok) return await read(response);
      await response.body?.cancel();
      if (response.status === 404) return null;
      if (response.status === 429) {
        throw new Stop(`${this.url} takes no more requests for now. Try again in a minute.`, EXIT.unavailable);
      }
      throw new Stop(`${this.url} answered with status ${response.status}.`, EXIT.unavailable);
    } catch (error) {
      if (error instanceof Stop) throw error;
      throw new Stop(`${this.url} doesn't answer.`, EXIT.unavailable, error);
    }
  }

  private strange(): never {
    throw new Stop(`${this.url} doesn't answer like Kireal's API.`, EXIT.unavailable);
  }
}

export const NO_REPORT = "Kireal has no report with this hash.";

/** Lines up the columns of a table. Numbers stand at the right of theirs, so that their digits line up. */
export function table(rows: readonly (readonly string[])[], numbers: readonly number[] = []): string {
  const widths = (rows[0] ?? []).map((_, i) => Math.max(...rows.map((row) => [...(row[i] ?? "")].length)));
  const lines = rows.map((row) =>
    row
      .map((cell, i) => {
        const space = " ".repeat((widths[i] ?? 0) - [...cell].length);
        return numbers.includes(i) ? space + cell : cell + space;
      })
      .join("   ")
      .trimEnd(),
  );
  return `${lines.join("\n")}\n`;
}

/** The time of a block, for people. */
export const timeText = (seconds: bigint) =>
  `${new Date(Number(seconds) * 1000).toISOString().slice(0, 19).replace("T", " ")} UTC`;
