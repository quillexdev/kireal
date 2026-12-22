// Downloads the released second engine while the image is built, and refuses any other file:
//   node fetch-engine.mjs <url> <sha256> <path>
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";

const [url, expected, path] = process.argv.slice(2);
if (!url || !expected || !path) throw new Error("Usage: fetch-engine.mjs <url> <sha256> <path>");
const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
if (!response.ok) throw new Error(`${url} answered ${response.status}`);
const file = Buffer.from(await response.arrayBuffer());
const actual = createHash("sha256").update(file).digest("hex");
if (actual !== expected) throw new Error(`${url} has the hash ${actual}, not ${expected}`);
writeFileSync(path, file, { mode: 0o755 });
console.log(`${path}: ${file.length} bytes, ${actual}`);
