import type { Address, Hex } from "@kireal/engine";
import { english, mnemonicToAccount, privateKeyToAddress } from "viem/accounts";

/** After one of these words a slash starts a regular expression. After any other word it's a division. */
const BEFORE_VALUE = new Set(
  "return typeof case in of delete void throw new else do instanceof yield await".split(" "),
);
const PIECE =
  /\s+|\/\/.*|\/\*[\s\S]*?\*\/|"(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*'|[\w$\u0080-\uffff]+|\+\+|--|[\s\S]/y;
const REGEX = /\/(?:[^/\\\n[]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/\w*/y;
const TEMPLATE = /((?:[^`\\$]|\\[\s\S]|\$(?!\{))*)(`|\$\{)/y;
const ESCAPES: Readonly<Record<string, string>> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", 0: "\0" };

const read = (raw: string) =>
  raw.replace(/\\(?:u\{([\da-f]+)\}|u([\da-f]{4})|x([\da-f]{2})|(\r?\n)|([\s\S]))/gi, (_, a, b, c, line, char) =>
    line !== undefined
      ? ""
      : char !== undefined
        ? (ESCAPES[char] ?? char)
        : String.fromCodePoint(Number.parseInt(a ?? b ?? c, 16)),
  );

/**
 * The texts in a script: its strings, and the fixed parts of its templates. In the script itself, a search for words
 * would also find names of variables. It throws if it loses its way, so nothing is skipped silently.
 */
export function literalsOf(source: string): string[] {
  const found: string[] = [];
  /** Brackets that are open. A template is open while one of its values is read. */
  const open: string[] = [];
  let at = 0;
  /** Whether a value has just ended, so that a slash means a division. */
  let isValue = false;
  let last = "";
  const next = (kind: RegExp) => {
    kind.lastIndex = at;
    const match = kind.exec(source);
    if (!match) throw new Error(`The script can't be read at character ${at}: ${source.slice(at, at + 40)}`);
    at = kind.lastIndex;
    return match;
  };
  const template = () => {
    const [, text = "", end] = next(TEMPLATE);
    if (text) found.push(read(text));
    if (end === "`") isValue = true;
    else {
      open.push("`");
      isValue = false;
    }
  };
  while (at < source.length) {
    const start = at;
    const [piece] = next(PIECE);
    const first = piece[0] as string;
    if (/^(?:\s|\/[/*])/.test(piece)) continue;
    if ((first === '"' || first === "'") && piece.length > 1) {
      found.push(read(piece.slice(1, -1)));
      isValue = true;
    } else if (first === "`") template();
    else if (first === "/" && !isValue) {
      at = start;
      next(REGEX);
      isValue = true;
    } else if (/[\w$\u0080-\uffff]/.test(first)) isValue = last === "." || !BEFORE_VALUE.has(piece);
    else if (first === "(") {
      // What comes after the condition of an `if` is a new statement.
      open.push(/^(?:if|while|for|with)$/.test(last) ? "if" : "(");
      isValue = false;
    } else if (first === ")") {
      const opened = open.pop();
      if (opened !== "(" && opened !== "if") throw new Error(`There is a bracket too many at character ${start}`);
      isValue = opened === "(";
    } else if (first === "{" || first === "[") {
      open.push(first);
      isValue = false;
    } else if (first === "]" || first === "}") {
      const opened = open.pop();
      if (first === "}" && opened === "`") template();
      else if (opened === (first === "]" ? "[" : "{")) isValue = first === "]";
      else throw new Error(`There is a bracket too many at character ${start}`);
    } else isValue = piece === "++" || piece === "--";
    last = piece;
  }
  if (open.length > 0) throw new Error(`The script ended with ${open.length} open brackets`);
  return found;
}

/** Keys are smaller than this number of the curve secp256k1. */
const ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

/** Texts that only Uniswap's v3 SDK has. Its license is fine, but Kireal's own engine is the point. */
const SDK = ["No tick data provider was given", "TICK_SPACING_NONZERO", "RATIO_CURRENT", "NON_TOKEN_PERMIT"];
export const hasSdk = (source: string) => SDK.some((text) => source.includes(text));

/** Pages for people. Their long names aren't keys. */
const READABLE = ["github.com", "nextjs.org"];
/** URLs that carry a key: in a value with a telling name, or as a long part of the path of somebody else's host. */
export function keyedUrlsIn(source: string, own: readonly string[]): string[] {
  const urls = source.match(/\b(?:https?|wss?):\/\/[^\s"'`\\<>(){}]+/g) ?? [];
  return [...new Set(urls)].filter((text) => {
    const url = URL.parse(text);
    if (!url || own.includes(url.host) || READABLE.includes(url.host)) return false;
    if (url.password || [...url.searchParams.keys()].some((name) => /key|token|secret|auth/i.test(name))) return true;
    // An address isn't a secret.
    return url.pathname.split("/").some((part) => /^(?!0x)(?=.*\d)(?=.*[a-z])[\w-]{20,}$/i.test(part));
  });
}

const WORDS = new Set(english);
/** The account that a script can open: one of these by its private key, or any other by the twelve words of a wallet. */
export function accountIn(source: string, accounts: ReadonlySet<string>): Address | null {
  for (const digits of new Set(source.match(/(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/gi))) {
    // Most of these numbers are hashes, and a few are too large for a key.
    if (BigInt(`0x${digits}`) === 0n || BigInt(`0x${digits}`) >= ORDER) continue;
    const address = privateKeyToAddress(`0x${digits.toLowerCase()}` as Hex).toLowerCase() as Address;
    if (accounts.has(address)) return address;
  }
  for (const [words] of source.matchAll(/\b(?:[a-z]{3,8} ){11}[a-z]{3,8}\b/g)) {
    if (words.split(" ").every((word) => WORDS.has(word))) return mnemonicToAccount(words).address;
  }
  return null;
}
