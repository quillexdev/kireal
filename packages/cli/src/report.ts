import { access, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  buildSnapshot,
  type ChainConfig,
  createRpc,
  findV4Pools,
  isPoolOf,
  type LogQuery,
  LogReader,
  type LogReaderOptions,
  type QuoteAsset,
  quoteTokens,
  RequestBudget,
  readBlock,
  type SnapshotMeta,
  type V4Pool,
} from "@kireal/chain";
import { type Address, computeReport, parseResult, parseSnapshot, type ReportSize } from "@kireal/engine";
import { formatAmount, formatRatio, formatUnits } from "@kireal/engine/format";
import type { AbiEvent } from "viem";
import { Api, EXIT, misused, type Output, readOptions, readUrl, Stop, table, timeText } from "./common.ts";
import { explained, networkOf } from "./node.ts";

/** A node that lists no events for this long gets no more questions. The log reader itself would never give up. */
const PATIENCE_MS = 90_000;

/** Makes a report from what a node says, the same way as Kireal does, and prints it. */
export async function report(argv: readonly string[], io: Output, patience = PATIENCE_MS): Promise<number> {
  const { options, rest } = readOptions(argv, ["rpc", "quote", "api", "out"]);
  const [given = ""] = rest;
  if (rest.length !== 1 || !/^0x[0-9a-fA-F]{40}$/.test(given)) throw misused("report needs the address of one token");
  const token = given.toLowerCase() as Address;
  const quote = (options.quote ?? "ETH").toUpperCase();
  if (quote !== "ETH" && quote !== "USDG") throw misused("--quote is ETH or USDG");
  if (options.rpc === undefined) throw misused("report needs a node: --rpc <url>");
  const rpc = readUrl(options.rpc);
  const api = options.api === undefined ? null : new Api(options.api);
  // The search can take minutes, so a wrong folder should show now.
  if (options.out !== undefined) await access(dirname(options.out));

  const client = createRpc([rpc]);
  try {
    const { config, locks } = await networkOf(await client.getChainId(), api);
    const known = api && (await api.newest(token, quote));
    const others = quoteTokens(config.uniswap, quote);
    const pools = known ? known.v4Pools.filter((pool) => isPoolOf(pool, token, others)) : [];
    let next = known ? BigInt(known.blockNumber) + 1n : config.poolManagerBlock;
    const search = async () => {
      const { number } = await readBlock(client, "latest");
      if (number >= next) {
        const range = { config: { ...config, poolManagerBlock: next }, to: number };
        pools.push(...(await findPools(rpc, { ...range, token, quote }, io, patience)));
        next = number + 1n;
      }
      return number;
    };
    io.err("Looking for Uniswap v4 pools\n");
    await search();
    // Pools that appeared in the meantime. This takes no time, and ends at the block of the report.
    const block = await search();

    io.err(`Reading the pools at block ${block}\n`);
    const deployed = await client.getCode({ address: locks, blockNumber: block });
    const { bytes, meta } = await buildSnapshot(client, {
      token,
      quote,
      block,
      config,
      v4Pools: pools,
      // Nobody has to say which locks there are: the contract has them all.
      locks: deployed ? { contract: locks, ids: [], next: 1n } : null,
      budget: new RequestBudget(Number.POSITIVE_INFINITY),
    });
    io.out(reportText(bytes, meta, quote));
    if (options.out !== undefined) {
      await writeFile(options.out, bytes);
      io.err(`The snapshot is in ${options.out}\n`);
    }
    return EXIT.ok;
  } catch (error) {
    throw explained(error);
  }
}

interface Search {
  /** With the first block of the search as the one of PoolManager. */
  readonly config: ChainConfig;
  readonly token: Address;
  readonly quote: QuoteAsset;
  readonly to: bigint;
}

/** Finds a token's v4 pools in the chain's events, and tells how far it is. */
async function findPools(rpc: string, search: Search, io: Output, patience: number): Promise<V4Pool[]> {
  const { config, token, quote, to } = search;
  const silence = new AbortController();
  const timer = setTimeout(() => {
    const text =
      "This node doesn't list the chain's events, and that's where Uniswap v4 pools are found. Use another one.";
    silence.abort(new Stop(text, EXIT.unavailable));
  }, patience);
  // The token can stand on either side of a pool, so every block is searched twice.
  const all = 2n * (to - config.poolManagerBlock + 1n);
  let [done, told] = [0n, 0n];
  const reader = new Listener([rpc], { sleep: (ms, signal) => sleep(ms, undefined, { signal }) }, (blocks) => {
    timer.refresh();
    done += blocks;
    const tenths = (done * 10n) / all;
    if (tenths > told && all > 1_000_000n) io.err(`Searched ${tenths}0% of the blocks\n`);
    told = tenths;
  });
  try {
    return await findV4Pools(reader, config, token, quote, to, silence.signal);
  } catch (error) {
    // A pause that was cut short ends with an error of its own, which doesn't say why.
    throw silence.signal.aborted ? silence.signal.reason : error;
  } finally {
    clearTimeout(timer);
  }
}

/** Says how many blocks each answer was about. */
class Listener extends LogReader {
  private readonly onBlocks: (blocks: bigint) => void;

  constructor(urls: readonly string[], options: LogReaderOptions, onBlocks: (blocks: bigint) => void) {
    super(urls, options);
    this.onBlocks = onBlocks;
  }
  override async read<const E extends readonly AbiEvent[]>(
    query: LogQuery<E>,
    from: bigint,
    to: bigint,
    signal: AbortSignal,
  ) {
    const part = await super.read(query, from, to, signal);
    this.onBlocks(part.to - from + 1n);
    return part;
  }
}

const percent = (bps: number) => `${formatUnits(BigInt(bps), 2)}%`;

interface Units {
  readonly tokens: (value: bigint) => string;
  readonly money: (value: bigint) => string;
}
/**
 * What a report comes down to, in the words of the website (answerText in apps/web/lib/report.ts). `hasOthers` says
 * that there are pools whose part in a sale nobody computed, and that might buy some of what the others don't.
 */
function answerText(sizes: readonly ReportSize[], { tokens, money }: Units, hasOthers: boolean): string {
  const whole = sizes.at(-1);
  const largest = sizes.findLast(({ best }) => best.source !== "none");
  if (!whole || !largest) return "No pool would quote a sale of this token.";
  if (largest !== whole) {
    const { bps, best } = largest;
    return `The largest sale the pool would quote is ${percent(bps)} of what can be sold, for ${money(best.out)}.`;
  }
  const { amount, sold, faceValue, best } = whole;
  const ratio = formatRatio(best.out, faceValue);
  const sentences = [
    `If all ${tokens(amount)} that can be sold went to the pools now, sellers would get ${money(best.out)}.`,
  ];
  if (ratio !== null) sentences.push(`That's ${ratio} of its ${money(faceValue)} face value.`);
  if (best.source === "engine" && sold < amount) {
    const [which, rest] = hasOthers
      ? ["The pools that Kireal can compute", "Others might take some of the rest."]
      : ["The pools", "The rest couldn't be sold at any price."];
    sentences.push(`${which} run dry after ${tokens(sold)}. ${rest}`);
  }
  return sentences.join(" ");
}

/** A report as a page of text, with its hash at the end. */
export function reportText(bytes: Uint8Array, meta: SnapshotMeta, asset: QuoteAsset): string {
  const { result, hash } = computeReport(bytes);
  const { block, timestamp, token, quote, supply, pools, hooked } = parseSnapshot(bytes);
  const { sellable, face, sizes } = parseResult(result);
  const symbol = meta.symbol ?? "tokens";
  const tokens = (value: bigint) => `${formatAmount(value, token.decimals)} ${symbol}`;
  const money = (value: bigint) => `${formatAmount(value, quote.decimals)} ${asset}`;
  const left = Object.values(meta.skippedCounts).reduce((sum, count) => sum + count, 0);
  const hasOthers =
    hooked.length > 0 ||
    // The list can be cut, and then it doesn't show the pools beyond the limit.
    left > meta.skipped.length ||
    meta.skipped.some(({ reason }) => reason === "BEYOND_LIMIT" || reason === "TOO_MANY_TICKS");

  const facts = [
    ["Token", `${symbol}, ${token.address}`],
    ["Block", `${block}, ${timeText(timestamp)}`],
    ["Supply", tokens(supply)],
    ["Not counted", tokens(supply - sellable)],
    ["Can be sold", tokens(sellable)],
    ["Face value", money(face)],
    ["Pools", `${pools.length + hooked.length}${left > 0 ? `, and ${left} more that aren't part of the report` : ""}`],
  ];
  const quoted = sizes.some(({ best }) => best.source === "hook");
  const sales = sizes.map(({ bps, amount, faceValue, best: { source, out } }) => {
    const size = [percent(bps), tokens(amount)];
    if (source === "none") return [...size, "Not quoted", ""];
    const mark = quoted ? (source === "hook" ? " *" : "  ") : "";
    return [...size, `${money(out)}${mark}`, formatRatio(out, faceValue) ?? ""];
  });
  const notes = [
    quoted && "* From Uniswap's quoter, because the pool uses a hook that can change a sale.",
    meta.v2 && `This token also has a Uniswap v2 pair, ${meta.v2.pair}. Reports cover v3 and v4 pools only.`,
  ].filter((note) => typeof note === "string");
  return [
    `${answerText(sizes, { tokens, money }, hasOthers)}\n`,
    table(facts),
    table([["Sale", "Tokens", "Exit value", "Of face value"], ...sales], [0, 1, 2, 3]),
    ...(notes.length > 0 ? [`${notes.join("\n")}\n`] : []),
    `Report hash\n${hash}\n`,
  ].join("\n");
}
