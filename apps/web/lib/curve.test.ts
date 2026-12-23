import { describe, expect, it } from "vitest";
import { random } from "../../../engine/vectors/random.mjs";
import {
  afterSelling,
  costOfAll,
  isUnfinished,
  type LaunchCurve,
  MAX_TEXT,
  MAX_TRADES,
  priceLabel,
  priceOf,
  readCurve,
  readTyped,
  riseText,
  runTrades,
  type Trade,
  type TypedCurve,
  type TypedTrade,
  writeTyped,
} from "./curve";

const E18 = 10n ** 18n;
const NOTHING: TypedCurve = { eth: "", tokens: "", sale: "", fee: "", trades: [] };
/** 1 ETH and 1,000 tokens at the start, 750 of them for sale, and a fee of 1%. Easy to check by hand. */
const SMALL: TypedCurve = { ...NOTHING, eth: "1", tokens: "1000", sale: "750", fee: "1" };

function curveOf(typed: Partial<TypedCurve>): LaunchCurve {
  const { curve, problems } = readCurve({ ...SMALL, ...typed });
  if (!curve) throw new Error(JSON.stringify(problems));
  return curve;
}
const buy = (amount: string): TypedTrade => ({ kind: "buy", amount });
const sell = (amount: string): TypedTrade => ({ kind: "sell", amount });
const run = (trades: readonly TypedTrade[], typed: Partial<TypedCurve> = {}) => runTrades(curveOf(typed), trades);

describe("readCurve", () => {
  it("knows where a curve starts and ends", () => {
    const curve = curveOf({});
    expect(curve.start).toEqual({ x: E18, y: 1_000n * E18 });
    expect(curve.end).toEqual({ x: 4n * E18, y: 250n * E18 });
    expect(curve.feeBps).toBe(100n);
    expect(priceOf(curve.start)).toBe(E18 / 1_000n);
    expect(priceOf(curve.end)).toBe((16n * E18) / 1_000n);
    expect(riseText(curve)).toBe("16\u00a0times as high");
    // 3 / 0.99, rounded up
    expect(costOfAll(curve)).toBe(3_030_303_030_303_030_304n);
    expect(afterSelling(curve, 500n * E18)).toEqual({ x: 2n * E18, y: 500n * E18 });
  });
  it("rounds the end up", () => {
    expect(curveOf({ tokens: "10", sale: "7" }).end.x).toBe(3_333_333_333_333_333_334n);
  });
  it("waits for what's still missing, without complaining", () => {
    expect(readCurve(NOTHING)).toEqual({ start: null, curve: null, problems: {} });
    expect(readCurve({ ...SMALL, sale: " " })).toEqual({
      start: { x: E18, y: 1_000n * E18 },
      curve: null,
      problems: {},
    });
    expect(curveOf({ fee: "" }).feeBps).toBe(0n);
  });
  it.each([
    [{ eth: "abc" }, "eth", /^Enter a number/],
    [{ eth: "-1" }, "eth", /^Enter a number/],
    [{ eth: "0.0000000000000000001" }, "eth", /at most 18 decimals/],
    [{ eth: "0" }, "eth", /above zero/],
    [{ eth: "1000000000001" }, "eth", /^Enter at most 1,000,000,000,000\.$/],
    [{ tokens: "1e9" }, "tokens", /^Enter a number/],
    [{ tokens: "1000000000000000000.1" }, "tokens", /^Enter at most 1,000,000,000,000,000,000\.$/],
    [{ sale: "1000" }, "sale", /^This has to be less than the 1,000 virtual tokens\.$/],
    [{ sale: "1000.5" }, "sale", /less than the 1,000 virtual tokens/],
    [{ sale: "0" }, "sale", /above zero/],
    [{ fee: "1.255" }, "fee", /at most two decimals/],
    [{ fee: "100" }, "fee", /below 100%/],
    [{ fee: "-1" }, "fee", /^Enter a percentage/],
  ] as const)("refuses %j", (change, field, reason) => {
    const { curve, problems } = readCurve({ ...SMALL, ...change });
    expect(curve).toBeNull();
    expect(Object.keys(problems)).toEqual([field]);
    expect(problems[field]).toMatch(reason);
  });
});

describe("isUnfinished", () => {
  it.each(["0", "0.", "0.00", ".", "1,", "1,0", "12,34", "1 0,0", ""])("waits for more after %j", (text) => {
    expect(isUnfinished(text)).toBe(true);
  });
  it.each(["1", "0.2", "1,000", ".5", "x", "-", "1.2.3", "1e9", "0x1", "1.255", "0.0000000000000000001"])(
    "doesn't wait after %j",
    (text) => {
      expect(isUnfinished(text)).toBe(false);
    },
  );
});

describe("runTrades", () => {
  it("gives the numbers of docs/04", () => {
    const { trades, back } = run([buy("1"), sell("533804115.120603015075376884")], {
      tokens: "1073000191",
      sale: "793100000",
    });
    expect(trades).toEqual([
      {
        used: E18,
        spare: 0n,
        out: 533804115120603015075376884n,
        fee: E18 / 100n,
        after: { x: 1_990_000_000_000_000_000n, y: 539196075879396984924623116n },
      },
      {
        used: 533804115120603015075376884n,
        spare: 0n,
        out: 980_100_000_000_000_000n,
        fee: 9_900_000_000_000_000n,
        after: { x: E18, y: 1_073_000_191n * E18 },
      },
    ]);
    expect(back).toBe(980_100_000_000_000_000n);
  });
  it("starts each trade where the last one ended", () => {
    const { trades, now, paid, back } = run([buy("1"), buy("0.5"), sell("400")], { fee: "" });
    const outs = trades.map((trade) => (trade as Trade).out);
    // y goes from 1,000 to 1,000 / 2, to 1,000 / 2.5, and then back to 800.
    expect(outs).toEqual([500n * E18, 100n * E18, 1_250_000_000_000_000_000n]);
    expect(now).toEqual({ x: 1_250_000_000_000_000_000n, y: 800n * E18 });
    expect(paid).toBe(1_500_000_000_000_000_000n);
    expect(back).toBe(paid);
  });
  it("only takes what the last tokens cost", () => {
    const { trades, now, paid, back } = run([buy("1"), buy("100")]);
    expect(trades[1]).toEqual({
      // (4 - 1.99) / 0.99, rounded up
      used: 2_030_303_030_303_030_304n,
      spare: 100n * E18 - 2_030_303_030_303_030_304n,
      out: 252_512_562_814_070_351_759n,
      fee: 20_303_030_303_030_304n,
      after: { x: 4n * E18, y: 250n * E18 },
    });
    expect(now).toEqual(curveOf({}).end);
    expect(paid).toBe(E18 + 2_030_303_030_303_030_304n);
    // 3 ETH without the fee of the way back
    expect(back).toBe(2_970_000_000_000_000_000n);
  });
  it("says why a trade can't happen, and goes on without it", () => {
    const { trades, now } = run([
      sell("1"),
      buy(""),
      buy("1.2.3"),
      buy("1"),
      sell("497.5"),
      sell("0"),
      buy("9"),
      buy("1"),
      sell("750"),
    ]);
    expect(trades[0]).toMatch(/^Nobody has bought any tokens by then/);
    expect(trades[1]).toBeNull();
    expect(trades[2]).toMatch(/^Enter a number/);
    expect(trades[4]).toBe("Only 497.487437185929648241 tokens have been bought by then.");
    expect(trades[5]).toMatch(/above zero/);
    expect(trades[7]).toMatch(/^Every token is sold by then/);
    expect(trades[8]).toMatchObject({ out: 2_970_000_000_000_000_000n });
    expect(now).toEqual(curveOf({}).start);
  });
  it("lets sellers have what they typed from its own error", () => {
    expect(run([buy("1"), sell("497.487437185929648241")]).now).toEqual(curveOf({}).start);
  });

  it("adds up over 20,000 random curves and trades", () => {
    const text = (value: bigint) => `${value / E18}.${(value % E18).toString().padStart(18, "0")}`;
    const seen = { buys: 0, last: 0, sales: 0, refused: 0 };
    for (let seed = 1; seed <= 20_000; seed++) {
      const r = random(seed);
      // Up to the limits: 10^12 ETH are 100 bits, and 10^18 tokens are 120 bits.
      const [x, y] = [r.sized(99, 1), r.sized(119, 2)];
      const sale = r.chance(0.2) ? y - 1n : 1n + r.below(y - 1n);
      const typed = {
        eth: text(x),
        tokens: text(y),
        sale: text(sale),
        fee: r.pick(["", "0.3", "1", "50", "99.99"]) as string,
      };
      const curve = curveOf(typed);
      const { start, end, k } = curve;
      if (end.x * end.y < k || end.y !== start.y - sale) expect.fail(`the end is wrong for seed ${seed}`);
      const trades = Array.from({ length: r.int(1, 8) }, () =>
        r.chance(0.6) ? buy(text(r.sized(99, 1))) : sell(text(r.sized(119, 1))),
      );
      const result = runTrades(curve, trades);
      let [now, fees, got] = [start, 0n, 0n];
      for (const [i, trade] of result.trades.entries()) {
        if (trade === null || typeof trade === "string") {
          seen.refused++;
          continue;
        }
        const { used, spare, out, fee, after } = trade;
        const isBuy = trades[i]?.kind === "buy";
        seen[isBuy ? (spare > 0n ? "last" : "buys") : "sales"]++;
        if (after.x * after.y < k) expect.fail(`C1 fails for seed ${seed}`);
        if (after.y < end.y || after.y > start.y) expect.fail(`more is sold than there is, seed ${seed}`);
        if (after.x - now.x !== (isBuy ? used - fee : -(out + fee))) expect.fail(`C2 fails for seed ${seed}`);
        if (now.y - after.y !== (isBuy ? out : -used)) expect.fail(`tokens don't add up for seed ${seed}`);
        if ([used, spare, out, fee].some((amount) => amount < 0n)) expect.fail(`a number is negative, seed ${seed}`);
        if (text(used + spare) !== trades[i]?.amount) expect.fail(`it isn't what was typed, seed ${seed}`);
        fees += fee;
        if (!isBuy) got += out;
        now = after;
      }
      if (now.x !== result.now.x || now.y !== result.now.y) expect.fail(`the state is wrong for seed ${seed}`);
      // C3: if everyone sells back, the curve is where it began, and what's missing is exactly the fees.
      const gross = now.x - start.x;
      const last = result.back - got;
      if (last < 0n || last > gross) expect.fail(`the last sale is wrong for seed ${seed}`);
      if (result.paid - result.back !== fees + (gross - last)) expect.fail(`the rest isn't fees for seed ${seed}`);
    }
    for (const count of Object.values(seen)) expect(count).toBeGreaterThan(3_000);
  });
});

describe("the URL", () => {
  const reread = (typed: TypedCurve) =>
    readTyped(new URLSearchParams(new URLSearchParams(writeTyped(typed)).toString()));
  it("carries everything that was typed, wrong or not", () => {
    const typed = { ...SMALL, eth: " 1,5 ", fee: "é&=#%", trades: [buy("1"), sell(""), sell("5 000"), buy("x\u202e")] };
    expect(reread(typed)).toEqual(typed);
    expect(reread(NOTHING)).toEqual(NOTHING);
    expect(readTyped(null)).toEqual(NOTHING);
  });
  it("can't bring more than the page takes", () => {
    const { eth, trades } = readTyped(
      new URLSearchParams({ eth: "1".repeat(5_000), trades: `buy ${"9".repeat(5_000)}\n`.repeat(5_000) }),
    );
    expect(eth).toHaveLength(MAX_TEXT);
    expect(trades).toHaveLength(MAX_TRADES);
    expect(trades[0]?.amount).toHaveLength(MAX_TEXT);
  });
  it("ignores what isn't a trade", () => {
    expect(readTyped(new URLSearchParams({ trades: "steal 5\nbuy 1\nbuy\n\nsell  2" })).trades).toEqual([
      buy("1"),
      sell(" 2"),
    ]);
  });
});

describe("texts", () => {
  it("write prices out", () => {
    expect(priceLabel(931_966_028n)).toBe("0.0000000009319\u00a0ETH");
    expect(priceLabel(0n)).toBe("<0.000000000000000001\u00a0ETH");
    expect(priceLabel(12n * E18)).toBe("12\u00a0ETH");
  });
  it("say how far the price rises", () => {
    expect(riseText(curveOf({ sale: "100" }))).toBe("23.4% higher");
    expect(riseText(curveOf({ sale: "0.001" }))).toBe("<0.01% higher");
    expect(riseText(curveOf({ sale: "292.8" }))).toBe("99.9% higher");
    expect(riseText(curveOf({ sale: "292.9" }))).toBe("2\u00a0times as high");
    expect(riseText(curveOf({ sale: "990" }))).toBe("10,000\u00a0times as high");
  });
});
