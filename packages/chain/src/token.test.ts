import { type Address, type Hex, KirealError } from "@kireal/engine";
import { concat, encodeAbiParameters, encodeFunctionData, stringToHex, toFunctionSelector, toHex } from "viem";
import { describe, expect, it } from "vitest";
import { random } from "../../../engine/vectors/random.mjs";
import { erc20Abi } from "./abis.ts";
import { DEAD, ETH } from "./config.ts";
import { BlockReader } from "./multicall.ts";
import { burnGas, FakeChain, gasLeft, Revert, useGas } from "./testing.ts";
import { cleanText, readBalances, readText, readToken, readTokenSafely } from "./token.ts";

const TOKEN = `0x${"70".repeat(20)}` as Address;
const HOLDER = `0x${"0a".repeat(20)}` as Address;
const MAX = (1n << 256n) - 1n;
const word = (value: bigint) => toHex(value, { size: 32 });
const string = (value: string) => encodeAbiParameters([{ type: "string" }], [value]);
const refuse = (reason: Hex = "0x") => {
  throw new Revert(reason);
};

type Question = "decimals" | "totalSupply" | "symbol" | "name" | "balanceOf";
type Answers = Partial<Record<Question, (data: Hex) => Hex>>;
const NORMAL: Answers = {
  decimals: () => word(18n),
  totalSupply: () => word(1_000n),
  symbol: () => string("KIRA"),
  name: () => string("Kira Token"),
  balanceOf: () => word(5n),
};
const SELECTORS = Object.fromEntries(
  erc20Abi.map((item) => [toFunctionSelector(item), item.name as Question] as const),
);

/** A token that answers with exactly these bytes. */
function chainWith(answers: Answers) {
  const chain = new FakeChain();
  chain.contracts.set(TOKEN, (data) => {
    const work = { ...NORMAL, ...answers }[SELECTORS[data.slice(0, 10)] as Question];
    return work ? work(data) : refuse();
  });
  const given: number[] = [];
  chain.before = (method, _, gas) => {
    if (method === "eth_call") given.push(gas);
  };
  const reader = () => new BlockReader(chain.client, chain.block);
  return {
    chain,
    given,
    read: () => readToken(reader(), TOKEN),
    balances: (of: Address[]) => readBalances(reader(), TOKEN, of),
  };
}
const errorOf = (work: Promise<unknown>) =>
  work.then(
    () => null,
    (error) => (error instanceof KirealError ? { code: error.code, ...error.detail } : String(error)),
  );
/** A text with an offset and a length that don't have to be true. */
const crafted = (offset: bigint, length: bigint, text: Hex = "0x") => concat([word(offset), word(length), text]);

/** It has an answer, but no gas left to return it. */
const withLastGas = () => {
  useGas(gasLeft());
  return string("late");
};

describe("a token", () => {
  it("is read with little gas and few requests", async () => {
    const { chain, given, read } = chainWith({});
    const token = { address: TOKEN, decimals: 18, supply: 1_000n, symbol: "KIRA", name: "Kira Token" };
    expect(await read()).toEqual(token);
    expect(await readTokenSafely(chain.client, TOKEN, 7n)).toEqual(token);
    expect(chain.requests).toHaveLength(6);
    expect(chain.requests.slice(3).every(({ block }) => block === 7n)).toBe(true);
    expect(new Set(given)).toEqual(new Set([5_000_000]));
  });

  it("must be a contract", async () => {
    const { chain, read } = chainWith({});
    chain.contracts.clear();
    expect(await errorOf(read())).toEqual({ code: "TOKEN_NOT_FOUND", token: TOKEN });
  });

  it("must say how many decimals it has, and how large its supply is", async () => {
    const short = `0x${"00".repeat(30)}12` as Hex;
    for (const answer of [
      () => refuse(),
      () => refuse(string("no")),
      () => "0x" as Hex,
      () => short,
      () => burnGas(),
    ]) {
      for (const question of ["decimals", "totalSupply"] as const) {
        const { given, read } = chainWith({ [question]: answer });
        expect(await errorOf(read())).toEqual({ code: "NOT_ERC20", token: TOKEN });
        // However it behaves, it can't make this expensive.
        expect(given.length).toBeLessThanOrEqual(4);
        expect(new Set(given)).toEqual(new Set([5_000_000]));
      }
    }
  });

  it("may have up to 36 decimals", async () => {
    for (const decimals of [0n, 6n, 36n]) {
      expect(await chainWith({ decimals: () => word(decimals) }).read()).toMatchObject({ decimals: Number(decimals) });
    }
    for (const decimals of [37n, 255n, 256n, 1n << 64n, MAX]) {
      const error = await errorOf(chainWith({ decimals: () => word(decimals) }).read());
      expect(error).toEqual({ code: "BAD_DECIMALS", decimals: String(decimals) });
    }
  });

  it("may have the largest supply there is, and may say more than it was asked", async () => {
    const chatty = (value: bigint) => () => concat([word(value), `0x${"ff".repeat(99)}`]);
    const { read } = chainWith({ decimals: chatty(9n), totalSupply: chatty(MAX) });
    expect(await read()).toMatchObject({ decimals: 9, supply: MAX });
  });

  it("doesn't need a symbol or a name, and one of them can't take the other one away", async () => {
    for (const bad of [() => refuse(), () => "0x" as Hex, () => burnGas(), withLastGas]) {
      expect(await chainWith({ symbol: bad }).read()).toMatchObject({
        symbol: null,
        name: "Kira Token",
        supply: 1_000n,
      });
      expect(await chainWith({ name: bad }).read()).toMatchObject({ symbol: "KIRA", name: null, supply: 1_000n });
      expect(await chainWith({ symbol: bad, name: bad }).read()).toMatchObject({ symbol: null, name: null });
    }
  });

  it("may answer with as much as its gas allows", async () => {
    // Memory gets more expensive the more of it is used, so this is near the most that fits.
    const giant = string("Giant ".repeat(90_000));
    const { read } = chainWith({ symbol: () => giant, name: () => giant });
    expect(await read()).toMatchObject({
      symbol: "Giant Giant Giant Giant Giant Gi",
      name: "Giant Giant Giant Giant Giant Gi",
    });
    // Still more than that doesn't arrive at all.
    const tooLarge = string("x".repeat(3_000_000));
    expect(await chainWith({ symbol: () => tooLarge }).read()).toMatchObject({ symbol: null, name: "Kira Token" });
  });
});

describe("the balances of a token", () => {
  it("come in the order of the addresses", async () => {
    const accounts = Array.from({ length: 60 }, (_, i) => toHex(i + 1, { size: 20 }));
    const { chain, given, balances } = chainWith({ balanceOf: (data) => word(BigInt(`0x${data.slice(-4)}`) * 3n) });
    expect(await balances(accounts)).toEqual(accounts.map((_, i) => BigInt(3 * i + 3)));
    expect(chain.requests.map(({ calls }) => calls)).toEqual([25, 25, 10]);
    expect(new Set(given)).toEqual(new Set([5_000_000]));
    expect(await balances([])).toEqual([]);
  });

  it("are 0 for the zero address if the token refuses to speak about it", async () => {
    const zero = encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [ETH] });
    for (const bad of [() => refuse(string("zero address")), () => burnGas()]) {
      const { balances } = chainWith({ balanceOf: (data) => (data === zero ? bad() : word(5n)) });
      expect(await balances([ETH, DEAD, HOLDER])).toEqual([0n, 5n, 5n]);
    }
  });

  it("aren't guessed for anybody else", async () => {
    const holder = encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [HOLDER] });
    for (const bad of [() => refuse(), () => burnGas(), () => "0x" as Hex, () => "0x05" as Hex]) {
      const { balances } = chainWith({ balanceOf: (data) => (data === holder ? bad() : word(5n)) });
      expect(await errorOf(balances([ETH, DEAD, HOLDER]))).toEqual({ code: "NOT_ERC20", token: TOKEN });
    }
  });
});

describe("a symbol or a name", () => {
  it("can be a string or, in old tokens, 32 bytes", () => {
    expect(readText(string("Wrapped Ether"))).toBe("Wrapped Ether");
    expect(readText(stringToHex("MKR", { size: 32 }))).toBe("MKR");
    // All 32 bytes, without a zero at the end.
    expect(readText(stringToHex("abcdefghijklmnopqrstuvwxyz012345"))).toBe("abcdefghijklmnopqrstuvwxyz012345");
    // What comes after the first zero byte isn't part of the text.
    expect(readText(concat([stringToHex("DAI"), "0x00", stringToHex("!", { size: 28 })]))).toBe("DAI");
    expect(readText(word(0n))).toBeNull();
    expect(readText(string(""))).toBeNull();
    expect(readText("0x")).toBeNull();
  });

  it("can't point outside of the answer, or anywhere that takes long", () => {
    const text = stringToHex("text", { size: 32 });
    // The usual place, and a place further on.
    expect(readText(crafted(32n, 4n, text))).toBe("text");
    expect(readText(concat([word(64n), word(MAX), word(4n), text]))).toBe("text");
    // A length beyond the end leaves what is there. The bytes after the text are zeros.
    for (const length of [32n, 33n, 4_096n, 1n << 32n, 1n << 255n, MAX]) {
      expect(readText(crafted(32n, length, text)), `length ${length}`).toBe("text");
    }
    for (const offset of [
      33n,
      95n,
      96n,
      97n,
      4_095n,
      4_096n,
      1n << 31n,
      1n << 32n,
      // The last four bytes alone would be the right place.
      (1n << 32n) + 32n,
      (1n << 255n) + 32n,
      1n << 255n,
      MAX - 31n,
      MAX,
    ]) {
      expect(readText(crafted(offset, 4n, text)) ?? "", `offset ${offset}`).not.toContain("text");
    }
    // An offset that points at itself says that the text has no bytes.
    expect(readText(crafted(0n, 4n, text))).toBeNull();
  });

  it("is cut in the middle of a huge answer, not after reading all of it", () => {
    const start = performance.now();
    expect(readText(string("y".repeat(4_000_000)))).toBe("y".repeat(32));
    expect(readText(concat([word(3_000_000n), `0x${"61".repeat(3_000_100)}`]))).toBeNull();
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it("can't change how the text around it looks", () => {
    for (const [name, wanted] of [
      // Direction marks: without them, the rest of a sentence could run backwards.
      ["\u202egnp.\u202cexe", "gnp.exe"],
      ["\u2066a\u2069\u200e\u200f\u061c", "a"],
      // Invisible characters, which would make two names look the same.
      ["US\u200bDG\ufeff\u00ad\u2060", "USDG"],
      // Control characters, also those that Unicode has for tags.
      ["\u0000A\u0007B\u001b[31mC\u009f\u{e0041}", "AB[31mC"],
      // Every kind of space is one normal space, and none stays at an end.
      [" \t a\r\n\r\n b\u2028c\u3000d\u00a0\u00a0e  ", "a b c d e"],
      // Accents, but not a tower of them. The first one here becomes part of the letter.
      ["Zoe\u0308", "Zo\u00eb"],
      [`Z${"\u0301\u0323".repeat(40)}`, "\u1e92\u0323\u0323"],
      // Halves of characters, private characters and those that don't exist.
      ["a\ud800b\ue000c\ufffdd\u0378", "abcd"],
      // Other alphabets are fine.
      ["Токен 代币 🚀", "Токен 代币 🚀"],
    ] as const) {
      expect(cleanText(name), JSON.stringify(name)).toBe(wanted);
    }
    expect(readText(concat([word(32n), word(3n), "0xff41fe"]))).toBe("A");
  });

  it("has at most 32 characters, and never half of one", () => {
    expect(cleanText("🚀".repeat(40))).toBe("🚀".repeat(32));
    expect(cleanText(`${"a".repeat(31)}  b`)).toBe("a".repeat(31));
    expect(cleanText(`${"\u200b".repeat(500)}late`)).toBe("late");
  });

  it("is missing if there is nothing to see in it", () => {
    // Letters without a shape. They pass as letters, so they are popular for names that look empty.
    const blanks = ["\u3164", "\u2800", "\u115f", "\u1160", "\uffa0", "\u034f", "\u200b", " ", "\ufe0f"];
    const kept = blanks.filter((blank) => cleanText(blank.repeat(3)) !== null);
    expect(kept.map((blank) => blank.codePointAt(0)?.toString(16))).toEqual([]);
  });

  it("is harmless whatever the bytes are", () => {
    const r = random(8);
    for (let i = 0; i < 4_000; i++) {
      const bytes = r.hex(r.pick([32, r.int(0, 31), r.int(33, 400)]));
      const data = r.pick([bytes, crafted(BigInt(r.int(0, 200)), BigInt(r.int(0, 300)), bytes), string(bytes)]);
      const text = readText(data);
      if (text === null) continue;
      expect(text, data).not.toMatch(/[\p{C}\p{Zl}\p{Zp}\ufffd]|^\s|\s$/u);
      expect([...text].length).toBeGreaterThan(0);
      expect([...text].length).toBeLessThanOrEqual(32);
    }
  });
});
