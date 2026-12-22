import { fail } from "./int.ts";

const NEWLINE = 0x0a;

/** Decodes a Kireal file: printable ASCII and line feeds only, ending with a line feed. */
export function decodeAscii(bytes: Uint8Array): string {
  if (bytes.length === 0 || bytes[bytes.length - 1] !== NEWLINE) fail("BAD_ENCODING");
  for (const byte of bytes) if (byte !== NEWLINE && (byte < 0x20 || byte > 0x7e)) fail("BAD_ENCODING");
  const parts: string[] = [];
  for (let at = 0; at < bytes.length; at += 8192) parts.push(String.fromCharCode(...bytes.subarray(at, at + 8192)));
  return parts.join("");
}
export function encodeAscii(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code !== NEWLINE && (code < 0x20 || code > 0x7e)) fail("BAD_ENCODING");
    bytes[i] = code;
  }
  return bytes;
}
