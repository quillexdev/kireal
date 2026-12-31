import { describe, expect, it, vi } from "vitest";
import type { Report } from "./api";
import { answerText, checkOf, dryText, hasAnchor, linkText, warningsOf } from "./report";

// The real file needs the variables of a build.
vi.mock("./site", () => ({ site: { apiUrl: "https://api.example" } }));

const ONE = 10n ** 18n;
type Size = Report["sizes"][number];
interface Sale {
  readonly bps?: number;
  /** How much the engine's pools take, and what they pay. */
  readonly sold?: bigint;
  readonly out?: bigint;
  /** What the best pool with a hook would pay. */
  readonly quoted?: bigint;
}
/** 1,000 tokens can be sold, with a face value of 10 ETH. */
const size = ({ bps = 10_000, sold = 0n, out = 0n, quoted }: Sale): Size => {
  const amount = (1_000n * ONE * BigInt(bps)) / 10_000n;
  const source = quoted !== undefined && quoted > out ? "hook" : out > 0n ? "engine" : "none";
  return {
    bps,
    amount: String(amount),
    faceValue: String(amount / 100n),
    engine: { sold: String(sold), out: String(out), legs: [] },
    quotes: quoted === undefined ? [] : [{ pool: 0, out: String(quoted) }],
    best: { source, pool: source === "hook" ? 0 : null, out: String(source === "hook" ? quoted : out) },
    check: null,
  };
};
const report = (sizes: readonly Sale[], changes: Partial<Report> = {}) =>
  ({
    token: { symbol: "REH", decimals: 18 },
    quote: { asset: "ETH" },
    sizes: sizes.map(size),
    hookedPools: [],
    skippedPools: [],
    skippedCount: 0,
    chainCheck: "match",
    correction: null,
    ...changes,
  }) as unknown as Report;
const skipped = (...reasons: Report["skippedPools"][number]["reason"][]) => ({
  skippedPools: reasons.map((reason) => ({ id: "0x1", reason })),
  skippedCount: reasons.length,
});
const HOOKED = { hookedPools: [{}] as unknown as Report["hookedPools"] };

describe("the answer in words", () => {
  const all = 1_000n * ONE;
  const start = "If all 1,000 REH that can be sold went to the pools now, sellers would get";

  it("says what sellers would get, and how much of the face value that is", () => {
    expect(answerText(report([{ sold: all, out: 4n * ONE }]))).toBe(
      `${start} 4 ETH. That's 40.0% of its 10 ETH face value.`,
    );
  });

  it("says that nobody buys the rest only if there's no other pool that might", () => {
    const dry = [{ sold: 250n * ONE, out: 2n * ONE }];
    const certain = "The pools run dry after 250 REH. The rest couldn't be sold at any price.";
    const open = "The pools that Kireal can compute run dry after 250 REH. Others might take some of the rest.";
    const answer = `${start} 2 ETH. That's 20.0% of its 10 ETH face value.`;
    expect(answerText(report(dry))).toBe(`${answer} ${certain}`);
    // These have nothing to pay with, or keep everything.
    expect(answerText(report(dry, skipped("NO_LIQUIDITY", "FULL_FEE", "EDGE_PRICE", "REFUSED")))).toMatch(certain);
    for (const others of [
      HOOKED,
      skipped("BEYOND_LIMIT"),
      skipped("NO_LIQUIDITY", "TOO_MANY_TICKS"),
      { ...skipped("NO_LIQUIDITY"), skippedCount: 2 },
    ]) {
      expect(answerText(report(dry, others))).toBe(`${answer} ${open}`);
    }
  });

  it("doesn't speak of dry pools if a pool with a hook takes everything for more", () => {
    const sizes = [{ sold: 250n * ONE, out: 2n * ONE, quoted: 3n * ONE }];
    expect(answerText(report(sizes, HOOKED))).toBe(`${start} 3 ETH. That's 30.0% of its 10 ETH face value.`);
  });

  it("names the largest sale as a share of what can be sold, if nobody quoted the whole", () => {
    const sizes = [{ bps: 10, quoted: ONE / 200n }, { bps: 2_500, quoted: ONE }, { bps: 5_000 }, {}];
    expect(answerText(report(sizes, HOOKED))).toBe(
      "The largest sale the pool would quote is 25% of what can be sold, for 1 ETH.",
    );
    expect(answerText(report([{ bps: 10 }, {}], HOOKED))).toBe("No pool would quote a sale of this token.");
  });

  it("has the same halves for a page, which puts the amount between them", () => {
    expect(dryText(report([])).join("X")).toBe("The pools run dry after X. The rest couldn't be sold at any price.");
    expect(dryText(report([], HOOKED)).join("X")).toBe(
      "The pools that Kireal can compute run dry after X. Others might take some of the rest.",
    );
  });
});

describe("what to know about a report before using its numbers", () => {
  const normal = report([{ sold: 1_000n * ONE, out: 4n * ONE }]);
  const answer = answerText(normal);

  it("is nothing for almost all of them, and then a link only says the answer", () => {
    for (const chainCheck of ["match", "partial", "quoted", "unavailable"] as const) {
      expect(warningsOf({ ...normal, chainCheck })).toEqual([]);
      expect(linkText({ ...normal, chainCheck })).toBe(answer);
    }
  });

  it("comes before the answer in a link, because apps cut long texts", () => {
    expect(linkText({ ...normal, correction: "One pool was counted twice." })).toBe(
      `This report was corrected. One pool was counted twice. ${answer}`,
    );
    expect(linkText({ ...normal, chainCheck: "differs" })).toBe(
      `This report differs from Uniswap's quoter. Treat it with care while we look into it. ${answer}`,
    );
  });

  it("names both, and ends the words of an operator who forgot to", () => {
    const both = { ...normal, chainCheck: "differs", correction: "One pool was counted twice" } as const;
    expect(warningsOf(both).map(({ title }) => title)).toEqual([
      "This report was corrected",
      "This report differs from Uniswap's quoter",
    ]);
    expect(linkText(both)).toContain("corrected. One pool was counted twice. This report differs");
  });

  it("says why there is no check without guessing", () => {
    const { text, tone } = checkOf({ ...normal, chainCheck: "unavailable" });
    expect([text, tone]).toEqual(["Couldn't be checked. Uniswap's quoter gave no answer.", "muted"]);
  });
});

describe("whether a report has an anchor that was just made", () => {
  const anchor = (n: number) => ({ by: "0xa", at: n, tx: `0x${n}`, first: n === 1 }) as const;
  const list = (count: number) => Array.from({ length: count }, (_, i) => anchor(i + 1));

  it("looks for its transaction, so another one that came first doesn't count", () => {
    expect(hasAnchor({ anchors: [], anchorCount: 0 }, "0x9", 0)).toBe(false);
    expect(hasAnchor({ anchors: list(1), anchorCount: 1 }, "0x9", 0)).toBe(false);
    expect(hasAnchor({ anchors: [...list(1), anchor(9)], anchorCount: 2 }, "0x9", 0)).toBe(true);
  });

  it("goes by their number if there are more than the list has", () => {
    expect(hasAnchor({ anchors: list(20), anchorCount: 25 }, "0x99", 25)).toBe(false);
    expect(hasAnchor({ anchors: list(20), anchorCount: 26 }, "0x99", 25)).toBe(true);
  });
});
