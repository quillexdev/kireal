import { mnemonicToAccount, privateKeyToAddress } from "viem/accounts";
import { expect, test } from "vitest";
import { accountIn, hasSdk, keyedUrlsIn, literalsOf } from "./scripts.ts";

test("reads strings and templates, and nothing else", () => {
  expect(literalsOf(`let beta="one \\"two\\"";f('it\\'s',{safe:1})`)).toEqual(['one "two"', "it's"]);
  expect(literalsOf(`\`a \${b(\`c \${'d'} e\`)+{f:1}.f} g\``)).toEqual(["a ", "c ", "d", " e", " g"]);
  expect(literalsOf(`"\\u0041\\x42\\u{43}\\n"// "no"\n/* 'no' */`)).toEqual(["ABC\n"]);
});

test("tells regular expressions from divisions", () => {
  expect(literalsOf(`x=a/b/"c";y=/["'\`]/g.test("d")`)).toEqual(["c", "d"]);
  expect(literalsOf(`if(a)/"/.test("b")&&c("d");return/[/"]/.exec("e")`)).toEqual(["b", "d", "e"]);
  expect(literalsOf(`f(a)/2+"b";g[0]/2+"c";i++/2+"d";a.return/2+"e"`)).toEqual(["b", "c", "d", "e"]);
});

test("doesn't give half of a script that it can't read", () => {
  expect(() => literalsOf(`f("a"`)).toThrow("open brackets");
  expect(() => literalsOf(`f("a"))`)).toThrow("a bracket too many");
  expect(() => literalsOf("`a")).toThrow("can't be read");
});

test("finds URLs with keys, but not addresses or Kireal's own hosts", () => {
  const find = (text: string) => keyedUrlsIn(`x("${text}")`, ["api.kireal.test"]);
  for (const url of [
    "https://eth.example.com/v2/AbCdEfGhIjKlMnOp1234567",
    "wss://example.com/?apikey=1",
    "https://rpc.example.com?dkey=abc",
    "https://user:pass@example.com/",
  ]) {
    expect(find(url)).toEqual([url]);
  }
  expect(find("https://eth.example.com/v2")).toEqual([]);
  expect(find(`https://explorer.example.com/address/0x${"ab".repeat(20)}`)).toEqual([]);
  expect(find("https://api.kireal.test/v1/abcdefghij1234567890xyz")).toEqual([]);
});

test("finds the key of a known account, and any words that open one", () => {
  const key = "ab".repeat(32);
  const known = new Set([privateKeyToAddress(`0x${key}`).toLowerCase() as `0x${string}`]);
  expect(accountIn(`a="0x${key}"`, known)).toBe([...known][0]);
  expect(accountIn(`a="${key.toUpperCase()}"`, known)).toBe([...known][0]);
  expect(
    accountIn(`a="${"cd".repeat(32)}",b="0x${key}00",c="${"f".repeat(64)}",d="${"0".repeat(64)}"`, known),
  ).toBeNull();
  const words = "test test test test test test test test test test test junk";
  expect(accountIn(`a="${words}"`, new Set())).toBe(mnemonicToAccount(words).address);
  expect(accountIn("these are twelve short words but they never open any account here", new Set())).toBeNull();
});

test("knows Uniswap's SDK by its messages", () => {
  expect(hasSdk('throw Error("No tick data provider was given")')).toBe(true);
  expect(hasSdk('throw Error("TICK")')).toBe(false);
});

test("doesn't take the name of a page or a commit for a key", () => {
  const page = "https://nextjs.org/docs/messages/404-get-initial-props";
  const commit = `https://github.com/quillexdev/kireal/tree/${"a1".repeat(20)}`;
  expect(keyedUrlsIn(`"${page}","${commit}"`, [])).toEqual([]);
  expect(keyedUrlsIn(`"https://node.example.com/${"a1".repeat(20)}"`, [])).toHaveLength(1);
});
