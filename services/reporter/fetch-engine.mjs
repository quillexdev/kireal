// Downloads the second engine that this commit names while the image is built, and refuses any other file:
//   node fetch-engine.mjs engine/release.json <path>
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const [release, path] = process.argv.slice(2);
if (!release || !path) throw new Error("Usage: fetch-engine.mjs <release.json> <path>");
const { url, sha256 } = JSON.parse(readFileSync(release, "utf8")).engine;
const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
if (!response.ok) throw new Error(`${url} answered ${response.status}`);
const file = Buffer.from(await response.arrayBuffer());
const actual = createHash("sha256").update(file).digest("hex");
if (actual !== sha256) throw new Error(`${url} has the hash ${actual}, not ${sha256}`);
writeFileSync(path, file, { mode: 0o755 });
console.log(`${path}: ${file.length} bytes, ${actual}`);
