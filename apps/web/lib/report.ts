import type { Hex } from "@kireal/engine/types";
import { ASSETS, type Asset, type Report, type ReportItem } from "./api";
import { amountText, bpsText, formatAmount, formatRatio, share, symbolOf, type Unit } from "./format";

/** One size of a sale, with the numbers that a page draws. */
export interface SizeView {
  readonly bps: number;
  readonly amount: bigint;
  readonly face: bigint;
  /** What sellers would get. Null if no pool takes this size and none could be asked. */
  readonly exit: bigint | null;
  /** How much of the amount the pools take. Less than the amount if they run dry. */
  readonly sold: bigint;
  readonly source: "engine" | "hook" | "none";
}
export const quoteUnit = (asset: Asset): Unit => ASSETS[asset];
export const tokenUnit = ({ token }: Pick<Report, "token">): Unit => token;

export function sizesOf(report: Report): SizeView[] {
  return report.sizes.map(({ bps, amount, faceValue, engine, best }) => {
    const all = BigInt(amount);
    return {
      bps,
      amount: all,
      face: BigInt(faceValue),
      exit: best.source === "none" ? null : BigInt(best.out),
      // A quoter only answers for a whole amount.
      sold: best.source === "engine" ? BigInt(engine.sold) : all,
      source: best.source,
    };
  });
}

/** The sentences that a report comes down to (docs/08 section 4). */
export interface AnswerParts {
  readonly kind: "full" | "part" | "none";
  readonly sellable: bigint;
  readonly face: bigint;
  readonly exit: bigint;
  readonly ratio: string | null;
  /** How much the pools take before they run dry. Null if they take everything. */
  readonly sold: bigint | null;
  /** The largest size that somebody quoted, if nobody quoted the whole. */
  readonly largest: number | null;
}

export function answerOf(report: Report): AnswerParts {
  const sizes = sizesOf(report);
  const whole = sizes.at(-1) as SizeView;
  const base = { sellable: whole.amount, face: whole.face };
  if (whole.exit !== null) {
    const sold = whole.sold < whole.amount ? whole.sold : null;
    return { ...base, kind: "full", exit: whole.exit, ratio: formatRatio(whole.exit, whole.face), sold, largest: null };
  }
  const largest = sizes.findLast(({ exit }) => exit !== null);
  if (!largest) return { ...base, kind: "none", exit: 0n, ratio: null, sold: null, largest: null };
  return { ...base, kind: "part", exit: largest.exit as bigint, ratio: null, sold: null, largest: largest.bps };
}

/** Whether there are pools whose part in a sale Kireal can't compute, and that might buy some of what the others don't. */
const hasOthers = ({ hookedPools, skippedPools, skippedCount }: Report) =>
  hookedPools.length > 0 ||
  // The list ends with the reasons that matter least, so one that was cut can hide such a pool.
  skippedCount > skippedPools.length ||
  skippedPools.some(({ reason }) => reason === "BEYOND_LIMIT" || reason === "TOO_MANY_TICKS");

/** What stands before and after the amount that the pools take, if that isn't everything. */
export const dryText = (report: Report): readonly [string, string] =>
  hasOthers(report)
    ? ["The pools that Kireal can compute run dry after ", ". Others might take some of the rest."]
    : ["The pools run dry after ", ". The rest couldn't be sold at any price."];

/** The answer as plain text. */
export function answerText(report: Report): string {
  const { kind, sellable, face, exit, ratio, sold, largest } = answerOf(report);
  const [token, quote] = [tokenUnit(report), quoteUnit(report.quote.asset)];
  if (kind === "none") return "No pool would quote a sale of this token.";
  if (kind === "part") {
    return `The largest sale the pool would quote is ${bpsText(largest ?? 0)} of what can be sold, for ${amountText(exit, quote)}.`;
  }
  const [before, after] = dryText(report);
  const sentences = [
    `If all ${amountText(sellable, token)} that can be sold went to the pools now, sellers would get ${amountText(exit, quote)}.`,
    ratio && `That's ${ratio} of its ${amountText(face, quote)} face value.`,
    sold !== null && `${before}${formatAmount(sold, token.decimals)} ${symbolOf(token)}${after}`,
  ];
  return sentences.filter(Boolean).join(" ");
}

/** What to know about a report before using its numbers. */
export interface Warning {
  readonly tone: "warn" | "danger";
  /** Enough for a list. */
  readonly title: string;
  readonly text: string;
}
/** They stand wherever numbers of a report do. Almost no report has one. */
export function warningsOf({ correction, chainCheck }: Pick<ReportItem, "correction" | "chainCheck">): Warning[] {
  const warnings: Warning[] = [];
  if (correction) warnings.push({ tone: "warn", title: "This report was corrected", text: correction });
  if (chainCheck === "differs") {
    const text = "Treat it with care while we look into it.";
    warnings.push({ tone: "danger", title: "This report differs from Uniswap's quoter", text });
  }
  return warnings;
}

/** What a link to a report says about it. Apps cut a long text at its end, so the warnings come first. */
export function linkText(report: Report): string {
  const warnings = warningsOf(report).map(({ title, text }) => `${title}. ${text}${/[.!?]$/.test(text) ? "" : "."}`);
  return [...warnings, answerText(report)].join(" ");
}

export const exitShare = ({ exit, face }: Pick<SizeView, "exit" | "face">) => (exit === null ? 0 : share(exit, face));

export interface CheckView {
  readonly tone: "ok" | "warn" | "danger" | "muted";
  readonly text: string;
}
/** One answer of Uniswap's quoter for each part of each sale, or for a whole sale that no pool pays for. */
const checksOf = ({ sizes }: Report) =>
  sizes.flatMap(({ engine, check }) =>
    engine.legs.length > 0 ? engine.legs.map((leg) => leg.check) : check === null ? [] : [check],
  );
/** What Uniswap's quoter said about a report. */
export function checkOf(report: Report): CheckView {
  const checks = checksOf(report);
  const answered = checks.filter((check) => check !== "unavailable").length;
  switch (report.chainCheck) {
    case "match":
      return { tone: "ok", text: "Matches Uniswap's quoter" };
    case "partial":
      return { tone: "warn", text: `Matches where the quoter could answer (${answered} of ${checks.length})` };
    case "differs":
      return {
        tone: "danger",
        text: "Differs from Uniswap's quoter. Treat this report with care while we look into it.",
      };
    case "quoted":
      return { tone: "ok", text: "Priced by Uniswap's quoter, and a trial sale was paid the same" };
    case "unavailable":
      return { tone: "muted", text: "Couldn't be checked. Uniswap's quoter gave no answer." };
  }
}

/**
 * Whether a report has an anchor that somebody has just made in the transaction `tx`. Only its oldest anchors are listed,
 * so a later one can only be seen in their number.
 */
export const hasAnchor = ({ anchors, anchorCount }: Pick<Report, "anchors" | "anchorCount">, tx: Hex, before: number) =>
  anchors.some((anchor) => anchor.tx === tx) || (anchorCount > anchors.length && anchorCount > before);

/** So many of the newest reports come with the first page: ten for its list, and the rest to find one for its picture. */
export const HOME_REPORTS = 50;

/** What the second engine is written in. */
export const ENGINE_NAME = { rust: "Rust", "rattle-safe": "Rattle", "rattle-proved": "Rattle" } as const;
