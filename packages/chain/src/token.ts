import { type Address, type Hex, KirealError } from "@kireal/engine";
import { encodeFunctionData, hexToBytes, type PublicClient } from "viem";
import { erc20Abi } from "./abis.ts";
import { ETH } from "./config.ts";
import { type Answer, BlockReader, type Call } from "./multicall.ts";

/** A token can be malicious, so a request that asks one for something never has more gas than this (docs/06 section 6). */
const TOKEN_GAS = 5_000_000n;
/** What one answer of an ordinary token takes at most. */
const USUAL_GAS = 100_000;
const MAX_DECIMALS = 36n;
/** The longest symbol or name that is kept, in characters. */
const MAX_TEXT = 32;
/** How much of a longer answer is looked at, in bytes. */
const MAX_ANSWER = 4_096;

export interface TokenInfo {
  readonly address: Address;
  readonly decimals: number;
  readonly supply: bigint;
  /** Written by whoever made the token, so it's only ever shown as plain text. Null if there is nothing to show. */
  readonly symbol: string | null;
  readonly name: string | null;
}

/** Reads a token that may do anything it likes: answer with nonsense, with megabytes or not at all. */
export function readTokenSafely(c: PublicClient, token: Address, block: bigint): Promise<TokenInfo> {
  return readToken(new BlockReader(c, block), token);
}

export async function readToken(reader: BlockReader, token: Address): Promise<TokenInfo> {
  const question = <T>(
    functionName: "decimals" | "totalSupply" | "symbol" | "name",
    decode: (data: Hex) => T,
  ): Call<T> => ({ to: token, data: encodeFunctionData({ abi: erc20Abi, functionName }), decode, gas: USUAL_GAS });
  const [exists, [decimals, supply], [symbol, name]] = await Promise.all([
    reader.hasCode(token),
    reader.settle([question("decimals", firstWord), question("totalSupply", firstWord)], TOKEN_GAS),
    reader.settle([question("symbol", readText), question("name", readText)], TOKEN_GAS),
  ]);
  if (!exists) throw new KirealError("TOKEN_NOT_FOUND", { token });
  if (!decimals?.ok || !supply?.ok) throw new KirealError("NOT_ERC20", { token });
  if (decimals.value > MAX_DECIMALS) throw new KirealError("BAD_DECIMALS", { decimals: String(decimals.value) });
  const textOf = (answer: Answer<string | null> | undefined) => (answer?.ok ? answer.value : null);
  return {
    address: token,
    decimals: Number(decimals.value),
    supply: supply.value,
    symbol: textOf(symbol),
    name: textOf(name),
  };
}

/** How much of the token each address has, in the order of the addresses. */
export async function readBalances(
  reader: BlockReader,
  token: Address,
  accounts: readonly Address[],
): Promise<bigint[]> {
  const calls = accounts.map((account) => ({
    to: token,
    data: encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [account] }),
    decode: firstWord,
    gas: USUAL_GAS,
  }));
  const answers = await reader.settle(calls, TOKEN_GAS);
  return answers.map((answer, i) => {
    if (answer.ok) return answer.value;
    // Some tokens refuse this question about the zero address. They don't let anybody send tokens there either.
    if (accounts[i] === ETH) return 0n;
    throw new KirealError("NOT_ERC20", { token });
  });
}

/** Tokens may return more than they should. Only the first number counts, as it does for a contract that calls them. */
function firstWord(data: Hex): bigint {
  if (data.length < 66) throw new Error("The answer is too short");
  return BigInt(data.slice(0, 66));
}

/** Reads a `string`, or the `bytes32` that some old tokens return instead. */
export function readText(data: Hex): string | null {
  const bytes = hexToBytes(data.slice(0, 2 + 2 * MAX_ANSWER) as Hex);
  if (bytes.length === 32) {
    const end = bytes.indexOf(0);
    return cleanText(decodeText(end < 0 ? bytes : bytes.subarray(0, end)));
  }
  // Every number beyond the limit means the same: too far away to look at.
  const numberAt = (at: number) => {
    const word = bytes.subarray(at, at + 32);
    if (word.length < 32 || word.subarray(0, 28).some((byte) => byte !== 0)) return MAX_ANSWER;
    return Math.min(MAX_ANSWER, new DataView(word.buffer, word.byteOffset + 28, 4).getUint32(0));
  };
  const at = numberAt(0);
  return cleanText(decodeText(bytes.subarray(at + 32, at + 32 + numberAt(at))));
}
const decodeText = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/**
 * Leaves what can stand in a line of text. Direction marks, control characters and letters that nobody can see could
 * change how the text around a name looks, and so could a pile of accents.
 */
export function cleanText(words: string): string | null {
  const text = words
    .normalize("NFC")
    .replace(/\s/gu, " ")
    .replace(/[\p{C}\p{Default_Ignorable_Code_Point}\u2800\uFFFD]/gu, "")
    .replace(/(\p{M}{2})\p{M}+/gu, "$1")
    .replace(/ +/g, " ")
    .trim();
  return [...text].slice(0, MAX_TEXT).join("").trim() || null;
}
