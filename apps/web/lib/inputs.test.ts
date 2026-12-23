import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MAX_POOLS, MAX_TICKS, parseSnapshot } from "@kireal/engine";
import { describe, expect, it } from "vitest";
import { headOf, MAX_SNAPSHOT_BYTES, readNode, readNumber, readReport, readSnapshot } from "./inputs";

const HASH = `0x${"ab".repeat(32)}` as const;
const TOKEN = `0x${"cd".repeat(20)}`;

describe("readReport", () => {
  it("takes a hash or any link to a report", () => {
    for (const text of [
      HASH,
      `  ${HASH.toUpperCase()}\n`,
      HASH.slice(2),
      `https://kireal.example/r/${HASH}`,
      `https://kireal.example/r/${HASH}/?x=1#pools`,
      `/verify?report=${HASH}`,
      `kireal.example/verify?a=b&report=${HASH}&c`,
    ]) {
      expect([text, readReport(text)]).toEqual([text, { value: HASH }]);
    }
  });
  it("says what is wrong with anything else", () => {
    expect(readReport(" ").problem).toContain("Paste");
    for (const text of [TOKEN, `https://kireal.example/t/${TOKEN}`]) {
      expect(readReport(text).problem).toContain("That's a token");
    }
    for (const text of ["reh", `${HASH}00`, HASH.slice(0, -1), `https://kireal.example/x/${HASH}00`]) {
      expect([text, readReport(text).problem]).toEqual([text, expect.stringContaining("isn't a report's link")]);
    }
  });
});

describe("readNode", () => {
  it("only takes what a browser may ask from here", () => {
    expect(readNode(" https://node.example/v1/key ")).toEqual({ value: "https://node.example/v1/key" });
    expect(readNode("wss://node.example").problem).toContain("WebSocket");
    expect(readNode("http://localhost:8545").problem).toContain("command line");
    for (const text of ["", "node.example", "localhost:8545", "ftp://node.example", "https://"]) {
      expect([text, readNode(text).problem]).toEqual([text, "The address of a node starts with https://."]);
    }
  });
});

describe("readSnapshot", () => {
  const vector = readFileSync(fileURLToPath(new URL("../../../engine/vectors/S2.snapshot", import.meta.url)));
  const text = vector.toString("utf8");
  const read = (...parts: BlobPart[]) => readSnapshot(new Blob(parts));

  it("gives the bytes of a snapshot, and what it's about", async () => {
    const { value = new Uint8Array() } = (await read(new Uint8Array(vector))) as { value?: Uint8Array };
    expect(Buffer.from(value).equals(vector)).toBe(true);
    const { chainId, block, timestamp, token, quote } = parseSnapshot(value);
    expect(headOf(value)).toEqual({
      chainId: Number(chainId),
      block: Number(block),
      time: Number(timestamp),
      token: token.address,
      quote: quote.address,
    });
  });
  it("names the files that people could take for one", async () => {
    const problems = await Promise.all([
      read(""),
      read("PK\u0003\u0004", "x".repeat(200)),
      read("kireal-result,1\nsnapshot"),
      read("kireal-snapshot,2\nchain,1"),
    ]);
    const words = ["empty", "isn't a Kireal snapshot", "a report's result", "newer format"];
    expect(problems.map(({ problem }) => problem)).toEqual(words.map((part) => expect.stringContaining(part)));
  });
  it("notices what editors do to a file", async () => {
    const twoBytes = new Uint8Array([...text].flatMap((letter) => [letter.charCodeAt(0), 0]));
    for (const changed of [`\uFEFF${text}`, text.replaceAll("\n", "\r\n"), new Uint8Array([0xff, 0xfe, ...twoBytes])]) {
      expect((await read(changed)).problem).toContain("Another program has changed");
    }
  });
  it("doesn't load a file that is too large", async () => {
    expect(MAX_SNAPSHOT_BYTES).toBe(MAX_POOLS * MAX_TICKS * 64);
    const file = new Blob([text, new Uint8Array(MAX_SNAPSHOT_BYTES)]);
    file.arrayBuffer = () => Promise.reject(new Error("Nobody may load all of it"));
    expect((await readSnapshot(file)).problem).toContain("too large");
  });
  it("survives something that can't be read", async () => {
    const folder = { size: 4_096, slice: () => ({ arrayBuffer: () => Promise.reject(new Error("a folder")) }) };
    expect((await readSnapshot(folder as unknown as Blob)).problem).toContain("Choose a single file");
  });
});

describe("readNumber", () => {
  it("reads numbers as people write them", () => {
    for (const [text, value] of [
      ["0", 0n],
      ["1,234,567", 1_234_567n],
      ["1 000_000", 1_000_000n],
      ["123456\n789", 123_456_789n],
      ["0xFF", 255n],
      ["1e18", 10n ** 18n],
      ["1.5E3", 1_500n],
      ["12.34e2", 1_234n],
    ] as const) {
      expect([text, readNumber("uint256", text)]).toEqual([text, { value }]);
    }
    expect(readNumber("int24", "-1")).toEqual({ value: -1n });
    expect(readNumber("int24", "\u2212887,272")).toEqual({ value: -887_272n });
  });
  it("only takes whole numbers", () => {
    for (const text of ["1.5", "1,5", "0.", "1.55e1"]) {
      const { problem } = readNumber("uint256", text);
      expect([text, problem]).toEqual([
        text,
        text.includes("e") ? "This isn't a number." : "Only whole numbers work here.",
      ]);
    }
    for (const text of ["ten", "-", "0x", "1-2", "--1", "e5"]) {
      expect([text, readNumber("int24", text).problem]).toEqual([text, "This isn't a number."]);
    }
    expect(readNumber("uint256", "9".repeat(5_000)).problem).toBe("This is too long.");
  });
  it("knows how much each type can hold", () => {
    for (const bits of [256, 160, 128, 64, 24] as const) {
      const most = 2n ** BigInt(bits) - 1n;
      expect(readNumber(`uint${bits}`, String(most))).toEqual({ value: most });
      expect(readNumber(`uint${bits}`, String(most + 1n)).problem).toBe(
        `The highest number here is 2^${bits} \u2212 1.`,
      );
      expect(readNumber(`uint${bits}`, "-1").problem).toBe("This can't be negative.");
    }
    expect(readNumber("int24", "8388608").problem).toBe("The highest number here is 8388607.");
    expect(readNumber("int24", "-8388609").problem).toBe("The lowest number here is -8388608.");
  });
});
