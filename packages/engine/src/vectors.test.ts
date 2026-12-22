import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { computeReport, KirealError, parseResult, parseSnapshot, sellableSupply, writeSnapshot } from "./index.ts";

const file = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../../../engine/vectors/${name}`, import.meta.url)));
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const hashes = JSON.parse(text(file("hashes.json"))) as Record<string, string>;
const code = (work: () => unknown): string => {
  try {
    work();
    return "no error";
  } catch (error) {
    return error instanceof KirealError ? error.code : String(error);
  }
};

describe("canonical vectors", () => {
  it.each(["S1", "S2", "S3", "S4", "S5", "S6", "S7"])("%s matches byte for byte", (name) => {
    const snapshot = file(`${name}.snapshot`);
    const progress: number[] = [];
    const { result, hash } = computeReport(snapshot, (p) => progress.push(p.done / p.total));
    expect(text(result)).toBe(text(file(`${name}.result`)));
    expect(hash).toBe(hashes[name]);
    expect(progress).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => n / 9));
  });

  it.each(["S1", "S2", "S3", "S4", "S5", "S6", "S7"])("%s survives a round trip, in any row order", (name) => {
    const snapshot = parseSnapshot(file(`${name}.snapshot`));
    const shuffled = {
      ...snapshot,
      excluded: [...snapshot.excluded].reverse(),
      pools: [...snapshot.pools].reverse().map((p) => ({ ...p, ticks: [...p.ticks].reverse() })),
      hooked: [...snapshot.hooked].reverse().map((h) => ({ ...h, quotes: new Map([...h.quotes].reverse()) })),
    };
    expect(text(writeSnapshot(shuffled))).toBe(text(file(`${name}.snapshot`)));
  });

  it("reads a result back", () => {
    const report = parseResult(file("S5.result"));
    expect(report.sellable).toBe(10n ** 24n);
    expect(report.sellable).toBe(sellableSupply(parseSnapshot(file("S5.snapshot"))));
    expect(report.reference).toEqual({ kind: "hook", index: 0 });
    expect(report.sizes).toHaveLength(8);
    expect(report.sizes[0]?.best).toEqual({ source: "hook", index: 0, out: 9700000000000000n });
    expect(report.sizes[1]?.best).toEqual({ source: "engine", index: null, out: 19289094097242959n });
    expect(report.sizes[7]?.legs).toEqual([{ pool: 0, sold: 10n ** 24n, out: 31514201304326615n }]);
    expect(parseResult(file("S4.result")).sizes[7]?.best).toEqual({ source: "none", index: null, out: 0n });
  });

  it("refuses a damaged result", () => {
    const good = text(file("S5.result"));
    const read = (t: string) => code(() => parseResult(new TextEncoder().encode(t)));
    expect(read(good)).toBe("no error");
    expect(read(good.slice(0, -1))).toBe("BAD_ENCODING");
    expect(read(good.replace("kireal-result,1", "kireal-result,2"))).toBe("BAD_VERSION");
    expect(read(good.replace("end,26", "end,27"))).toBe("BAD_END");
    expect(read(good.replace("reference,h0", "reference,x0"))).toBe("BAD_LINE");
    expect(read(good.replace("s,50,", "s,51,"))).toBe("BAD_ORDER");
    expect(read(good.replace("b,50,engine", "b,50,pool"))).toBe("BAD_LINE");
    expect(read(good.replace("face,", "face,0"))).toBe("BAD_NUMBER");
  });
});

describe("errors", () => {
  const S1 = text(file("S1.snapshot"));
  const S2 = text(file("S2.snapshot"));
  const S4 = text(file("S4.snapshot"));
  const run = (t: string) => code(() => computeReport(new TextEncoder().encode(t)));
  const x = (amount: string) =>
    S1.replace("\np,", `\nx,0x000000000000000000000000000000000000dead,burn,${amount}\np,`).replace("end,2", "end,3");

  it.each([
    ["no final line feed", S1.slice(0, -1), "BAD_ENCODING"],
    ["an empty file", "", "BAD_ENCODING"],
    ["a carriage return", S1.replaceAll("\n", "\r\n"), "BAD_ENCODING"],
    ["a leading zero in the supply", S1.replace("supply,", "supply,0"), "BAD_NUMBER"],
    ["a supply of 2^256", S1.replace(/supply,\d+/, `supply,${1n << 256n}`), "BAD_NUMBER"],
    ["a wrong count at the end", S1.replace("end,2", "end,3"), "BAD_END"],
    ["a line after the end", `${S1}end,2\n`, "BAD_END"],
    ["more excluded than the supply", x("1000000000000000000000001"), "SUPPLY_MISMATCH"],
    ["everything excluded", x("1000000000000000000000000"), "NOTHING_SELLABLE"],
    ["no pools", `${S1.split("\n").slice(0, 6).join("\n")}\nend,0\n`, "BAD_POOLS"],
    [
      "more liquidity removed than there is",
      S1.replace("i,-887200,1000000000000000000000", "i,-115200,1000000000000000000001"),
      "BAD_LIQUIDITY",
    ],
    ["a tick on the wrong side of the price", S1.replace("i,-887200", "i,-115000"), "BAD_ORDER"],
    [
      "quotes out of order",
      S4.replace("q,10,9700000000000000\nq,50,48000000000000000", "q,50,48000000000000000\nq,10,9700000000000000"),
      "BAD_ORDER",
    ],
    ["a quote for an unknown size", S4.replace("q,10,", "q,11,"), "BAD_ORDER"],
    ["another version", S1.replace("snapshot,1", "snapshot,2"), "BAD_VERSION"],
    ["another file type", S1.replace("kireal-snapshot", "kireal-result"), "BAD_HEADER"],
    ["an unknown row", S1.replace("i,-887200", "z,-887200"), "BAD_LINE"],
    [
      "a checksummed address",
      S1.replace("0x1111111111111111111111111111111111111111", "0x111111111111111111111111111111111111111A"),
      "BAD_ADDRESS",
    ],
    [
      "excluded rows out of order",
      S2.replace("0x8888888888888888888888888888888888888888,lock", "0x0000000000000000000000000000000000000001,lock"),
      "BAD_ORDER",
    ],
    ["a price at the lower limit", S1.replace("250478961935618224900932327", "4295128739"), "BAD_PRICE"],
    ["a fee of 100%", S1.replace(",10000,200,1", ",1000000,200,1"), "BAD_LINE"],
    ["a tick spacing of zero", S1.replace(",10000,200,1", ",10000,0,1"), "BAD_LINE"],
  ])("%s", (_, input, expected) => {
    expect(run(input)).toBe(expected);
  });

  it("refuses an amount that a signed 256-bit integer can't hold", () => {
    expect(run(S1.replace(/supply,\d+/, `supply,${1n << 255n}`))).toBe("OVERFLOW");
    expect(run(S1.replace(/supply,\d+/, `supply,${(1n << 255n) - 1n}`))).toBe("no error");
  });
});
