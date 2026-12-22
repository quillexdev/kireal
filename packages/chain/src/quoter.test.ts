import type { Address, Hex } from "@kireal/engine";
import { concat, encodeErrorResult, parseAbi, toHex } from "viem";
import { describe, expect, it } from "vitest";
import { random } from "../../../engine/vectors/random.mjs";
import { ETH, MAINNET } from "./config.ts";
import { askV3Quoter, askV4Quoter, refusalReason } from "./quoter.ts";
import { hookRefusal, notEnoughLiquidity } from "./testing.ts";

const errors = parseAbi([
  "error Error(string message)",
  "error Panic(uint256 code)",
  "error UnexpectedRevertBytes(bytes revertData)",
  "error WrappedError(address target, bytes4 selector, bytes reason, bytes details)",
  "error TooSoon(uint256 opensAt)",
]);
const HOOK = `0x${"c0".repeat(20)}` as Address;
const text = (message: string) => encodeErrorResult({ abi: errors, errorName: "Error", args: [message] });
const unexpected = (data: Hex) => encodeErrorResult({ abi: errors, errorName: "UnexpectedRevertBytes", args: [data] });
const wrapped = (reason: Hex) =>
  encodeErrorResult({ abi: errors, errorName: "WrappedError", args: [HOOK, "0x575e24b4", reason, "0x"] });
/** The same error inside of itself, this many times. */
const nested = (times: number, inside: Hex, wrap = unexpected): Hex =>
  times === 0 ? inside : wrap(nested(times - 1, inside, wrap));

describe("the reason of a refusal", () => {
  it("is found inside of what the quoter and PoolManager put around it", () => {
    expect(refusalReason(notEnoughLiquidity(`0x${"ab".repeat(32)}`).data)).toBe("NotEnoughLiquidity");
    expect(refusalReason(hookRefusal(HOOK, text("Trading isn't open yet")).data)).toBe("Trading isn't open yet");
    // A hook that fails without a word, as one that runs out of gas does.
    expect(refusalReason(hookRefusal(HOOK, "0x").data)).toBe("no reason given");
    const custom = encodeErrorResult({ abi: errors, errorName: "TooSoon", args: [1_800_000_000n] });
    expect(refusalReason(hookRefusal(HOOK, custom).data)).toBe(custom.slice(0, 10));
  });

  it("is a contract's own text, as one plain line", () => {
    expect(refusalReason(text("SPL"))).toBe("SPL");
    expect(refusalReason(text("a\u0000b\nc\u202ed\u200be\u007f é"))).toBe("abcde ");
    expect(refusalReason(text("x".repeat(5_000)))).toBe("x".repeat(100));
    expect(refusalReason(text(""))).toBe("no reason given");
    expect(refusalReason(text("\u202e\u200b"))).toBe("no reason given");
  });

  it("is the start of the data if nobody knows the error", () => {
    expect(refusalReason("0x")).toBe("no reason given");
    expect(refusalReason("0xdeadbeef")).toBe("0xdeadbeef");
    expect(refusalReason(encodeErrorResult({ abi: errors, errorName: "Panic", args: [0x11n] }))).toBe("0x4e487b71");
    // Shorter than a selector, and known errors whose content is missing or wrong.
    expect(refusalReason("0x12")).toBe("0x12");
    expect(refusalReason(text("cut off").slice(0, 80) as Hex)).toBe("0x08c379a0");
    expect(refusalReason(concat([text("").slice(0, 10) as Hex, toHex((1n << 256n) - 1n)]))).toBe("0x08c379a0");
    const bare = unexpected("0x").slice(0, 10) as Hex;
    expect(refusalReason(bare)).toBe(bare);
  });

  it("isn't searched for without an end", () => {
    expect(refusalReason(nested(3, text("deep")))).toBe("deep");
    for (const wrap of [unexpected, wrapped]) {
      for (const times of [4, 5, 40]) expect(refusalReason(nested(times, text("deeper"), wrap))).toBe("nested");
    }
  });

  it("is always a short plain text, whatever a contract returns", () => {
    const r = random(6);
    const known = [text("hello"), unexpected("0x"), wrapped("0x"), notEnoughLiquidity(`0x${"00".repeat(32)}`).data];
    for (let i = 0; i < 3_000; i++) {
      // Random bytes, sometimes behind the name of a known error, or a known error with one changed byte.
      const bytes = r.hex(r.int(0, 200));
      const base = r.pick(known);
      const at = 2 * r.int(1, base.length / 2 - 1);
      const data = r.pick([
        bytes,
        concat([base.slice(0, 10) as Hex, bytes]),
        `${base.slice(0, at)}${r.hex(1).slice(2)}${base.slice(at + 2)}` as Hex,
      ]);
      const reason = refusalReason(data);
      expect(reason, data).toMatch(/^[\x20-\x7e]{1,100}$/);
    }
  });
});

describe("a question for a quoter", () => {
  it("is the one that Uniswap's contracts know", () => {
    // Both selectors are those in Uniswap's own artifacts.
    const sale = { token: HOOK, quoteToken: MAINNET.uniswap.weth, fee: 3000, amount: (1n << 200n) + 5n };
    const v3 = askV3Quoter(MAINNET.uniswap, sale, 123);
    const word = (value: string | bigint) => BigInt(value).toString(16).padStart(64, "0");
    expect(v3).toMatchObject({ to: MAINNET.uniswap.v3Quoter, gas: 123 });
    // The limit for the price is 0, which means that there is none.
    const numbers = [HOOK, MAINNET.uniswap.weth, sale.amount, 3000n, 0n];
    expect(v3.data).toBe(`0xc6a5026a${numbers.map(word).join("")}`);
    // The first number is what the sale pays. The quoters return others after it.
    expect(v3.decode(`0x${[77n, 1n, 2n, 3n].map(word).join("")}`)).toBe(77n);

    const pool = { id: "0x", currency0: ETH, currency1: HOOK, fee: 0x800000, tickSpacing: 200, hooks: HOOK } as const;
    const v4 = askV4Quoter(MAINNET.uniswap, { pool, zeroForOne: false, amount: 9n }, 456);
    expect(v4).toMatchObject({ to: MAINNET.uniswap.v4Quoter, gas: 456 });
    // The question starts 32 bytes in. Its last part, the data for the hook, is empty and comes after eight words.
    const key = [ETH, HOOK, 0x800000n, 200n, HOOK];
    expect(v4.data).toBe(`0xaa9d21cb${[32n, ...key, 0n, 9n, 256n, 0n].map(word).join("")}`);
    expect(v4.decode(`0x${[78n, 1n].map(word).join("")}`)).toBe(78n);
  });
});
