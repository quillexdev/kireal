import type { Address, Hex, SolidityType } from "@kireal/engine";

/** What somebody typed or chose, or one sentence about what is wrong with it. */
export type Read<T> =
  { readonly value: T; readonly problem?: never } | { readonly problem: string; readonly value?: never };

/** Reads a report's hash, or takes it out of a link to the report. */
export function readReport(text: string): Read<Hex> {
  const given = text.trim();
  if (given === "") return { problem: "Paste a report's link or its hash." };
  const [, digits] = /(?:^|\/r\/|[?&]report=)(?:0x)?([0-9a-f]{64})(?:$|[/?#&])/i.exec(given) ?? [];
  if (digits) return { value: `0x${digits.toLowerCase()}` };
  if (/(?:^|\/t\/)0x[0-9a-f]{40}(?:$|[/?#])/i.test(given)) {
    return { problem: "That's a token, not a report. On the token's page, use Copy link below About this report." };
  }
  return { problem: "That isn't a report's link or hash. A hash starts with 0x and has 64 more characters." };
}

/** Reads the address of a node. Browsers only let this page talk to servers with a certificate. */
export function readNode(text: string): Read<string> {
  const given = text.trim();
  const protocol = URL.canParse(given) ? new URL(given).protocol : "";
  if (protocol === "https:") return { value: given };
  if (protocol === "ws:" || protocol === "wss:") {
    return { problem: "That's a WebSocket address. Use the node's address that starts with https://." };
  }
  if (protocol === "http:") {
    return {
      problem:
        "Your browser only lets this page ask addresses that start with https://. For a node on your own computer, use the command line tool.",
    };
  }
  return { problem: "The address of a node starts with https://." };
}

/** No snapshot is larger: 8 pools with 20,000 ticks each, and at most 64 bytes for a tick. */
export const MAX_SNAPSHOT_BYTES = 10_240_000;
const BROKEN = "Another program has changed how this file is saved. Download the snapshot again, and don't edit it.";

/** Reads a file, but only if it can be a snapshot. A film would fill the memory for nothing. */
export async function readSnapshot(file: Blob): Promise<Read<Uint8Array<ArrayBuffer>>> {
  try {
    if (file.size === 0) return { problem: "This file is empty." };
    const start = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await file.slice(0, 64).arrayBuffer());
    // Some editors put a mark at the start, two bytes for each letter, or two at the end of a line.
    const letters = start.replace(/[^\x21-\x7e]/g, "");
    if (/^kireal-snapshot,\d/.test(letters)) {
      if (!/^kireal-snapshot,\d+\n/.test(start)) return { problem: BROKEN };
      if (!start.startsWith("kireal-snapshot,1\n")) {
        return { problem: "This snapshot has a newer format than this page can read. Load the page again." };
      }
      if (file.size > MAX_SNAPSHOT_BYTES) return { problem: "This file is too large to be a snapshot." };
      return { value: new Uint8Array(await file.arrayBuffer()) };
    }
    if (letters.startsWith("kireal-result,")) {
      return { problem: "This file has a report's result. Choose its snapshot, which has everything to compute it." };
    }
    return { problem: "This isn't a Kireal snapshot. You get one with Download snapshot on the page of a report." };
  } catch {
    return { problem: "Your browser can't read this. Choose a single file." };
  }
}

/** What a snapshot is about. */
export interface SnapshotHead {
  readonly chainId: number;
  readonly block: number;
  /** Unix seconds. */
  readonly time: number;
  readonly token: Address;
  readonly quote: Address;
}
/** Reads the first lines of a snapshot that the engine has accepted. */
export function headOf(snapshot: Uint8Array): SnapshotHead {
  const lines = new TextDecoder().decode(snapshot.subarray(0, 500)).split("\n");
  const [, chain = [], block = [], token = [], quote = []] = lines.map((line) => line.split(","));
  return {
    chainId: Number(chain[1]),
    block: Number(block[1]),
    time: Number(block[2]),
    token: token[1] as Address,
    quote: quote[1] as Address,
  };
}

/** Longer than any number that a contract can hold. */
const MAX_DIGITS = 120;

/** Reads a whole number as people type it, for one of Solidity's types. */
export function readNumber(type: Exclude<SolidityType, "bool">, text: string): Read<bigint> {
  const given = text.replace(/[\s_]/g, "").replace("\u2212", "-");
  const digits = /^-?\d{1,3}(,\d{3})+$/.test(given) ? given.replaceAll(",", "") : given;
  if (digits.length > MAX_DIGITS) return { problem: "This is too long." };
  const value = numberOf(digits);
  if (value === null) {
    const isDecimal = /^-?[\d,]*[.,]\d*$/.test(digits);
    return { problem: isDecimal ? "Only whole numbers work here." : "This isn't a number." };
  }
  const bits = BigInt(type.replace(/\D/g, ""));
  const isSigned = type.startsWith("int");
  const [least, most] = isSigned ? [-(1n << (bits - 1n)), (1n << (bits - 1n)) - 1n] : [0n, (1n << bits) - 1n];
  if (value < least) return { problem: isSigned ? `The lowest number here is ${least}.` : "This can't be negative." };
  if (value > most) return { problem: `The highest number here is ${isSigned ? most : `2^${bits} \u2212 1`}.` };
  return { value };
}

function numberOf(text: string): bigint | null {
  if (/^(-?\d+|0x[0-9a-f]+)$/i.test(text)) return BigInt(text);
  // Solidity's short form: 1.5e18 is 15 with 17 zeros.
  const [, whole = "", fraction = "", power] = /^(-?\d+)(?:\.(\d+))?e(\d{1,2})$/i.exec(text) ?? [];
  const zeros = Number(power) - fraction.length;
  return zeros >= 0 ? BigInt(whole + fraction + "0".repeat(zeros)) : null;
}
