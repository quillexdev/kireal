import { decodeAscii } from "./ascii.ts";
import { readSmall, readUint, readWord } from "./fields.ts";
import { fail } from "./int.ts";
import { MAX_POOLS, SIZES } from "./snapshot.ts";
import type { ReportData, ReportSize } from "./types.ts";

/** Reads a `kireal-result,1` file. */
export function parseResult(bytes: Uint8Array): ReportData {
  const lines = decodeAscii(bytes)
    .slice(0, -1)
    .split("\n")
    .map((line) => line.split(","));
  let at = 0;
  const take = (name: string, count: number): string[] => {
    const fields = lines[at++];
    return fields && fields[0] === name && fields.length === count + 1 ? fields.slice(1) : fail("BAD_HEADER");
  };
  const index = (text: string) => readSmall(text, MAX_POOLS - 1);

  if (take("kireal-result", 1)[0] !== "1") fail("BAD_VERSION");
  const snapshotHash = readWord(take("snapshot", 1)[0] ?? "");
  const sellable = readUint(take("sellable", 1)[0] ?? "");
  const name = /^([ph])([0-7])$/.exec(take("reference", 1)[0] ?? "");
  if (!name) return fail("BAD_LINE");
  const face = readUint(take("face", 1)[0] ?? "");

  const first = at;
  const sizes: ReportSize[] = [];
  for (const bps of SIZES) {
    const same = (text: string | undefined) => {
      if (text !== String(bps)) fail("BAD_ORDER");
    };
    const [size, amount = "", sold = "", out = "", faceValue = ""] = take("s", 5);
    same(size);
    const legs: { pool: number; sold: bigint; out: bigint }[] = [];
    while (lines[at]?.[0] === "l") {
      const [legBps, pool = "", legSold = "", legOut = ""] = take("l", 4);
      same(legBps);
      const next = index(pool);
      if (next <= (legs.at(-1)?.pool ?? -1)) fail("BAD_ORDER");
      legs.push({ pool: next, sold: readUint(legSold), out: readUint(legOut) });
    }
    const quotes: { hook: number; out: bigint }[] = [];
    while (lines[at]?.[0] === "q") {
      const [quoteBps, hook = "", quoteOut = ""] = take("q", 3);
      same(quoteBps);
      const next = index(hook);
      if (next <= (quotes.at(-1)?.hook ?? -1)) fail("BAD_ORDER");
      quotes.push({ hook: next, out: readUint(quoteOut) });
    }
    const [bestBps, source = "", bestOut = ""] = take("b", 3);
    same(bestBps);
    const hook = /^h([0-7])$/.exec(source);
    if (!hook && source !== "engine" && source !== "none") fail("BAD_LINE");
    sizes.push({
      bps,
      amount: readUint(amount),
      sold: readUint(sold),
      out: readUint(out),
      faceValue: readUint(faceValue),
      legs,
      quotes,
      best: {
        source: hook ? "hook" : source === "engine" ? "engine" : "none",
        index: hook ? Number(hook[1]) : null,
        out: readUint(bestOut),
      },
    });
  }
  const body = at - first;
  if (readUint(take("end", 1)[0] ?? "") !== BigInt(body) || at !== lines.length) fail("BAD_END");
  return {
    snapshotHash,
    sellable,
    reference: { kind: name[1] === "p" ? "pool" : "hook", index: Number(name[2]) },
    face,
    sizes,
  };
}
