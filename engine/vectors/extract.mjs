// Writes the canonical vectors from docs/04 section 11, and the reference engine from section 10, exactly as they
// appear in the specification. Run from the repository root: node engine/vectors/extract.mjs
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const doc = readFileSync("docs/04-FINANCIAL-ENGINE.md", "utf8");
if (doc.includes("\r")) throw new Error("docs/04 must use LF line endings");
const out = "engine/vectors";
mkdirSync(out, { recursive: true });

const names = ["S1", "S2", "S3", "S4", "S5", "S6", "S7"];
const hashes = {};
for (const name of names) {
  const start = doc.indexOf(`### ${name} · `);
  const end = doc.indexOf("\n### ", start + 5);
  const part = doc.slice(start, end);
  const blocks = [...part.matchAll(/```\n([\s\S]*?)```/g)].map((m) => m[1]);
  const hash = /`reportHash`: `(0x[0-9a-f]{64})`/.exec(part)?.[1];
  if (start < 0 || blocks.length !== 2 || !hash) throw new Error(`${name} is incomplete`);
  if (!blocks[0].startsWith("kireal-snapshot,1\n") || !blocks[1].startsWith("kireal-result,1\n")) throw new Error(`${name} has the wrong blocks`);
  writeFileSync(`${out}/${name}.snapshot`, blocks[0]);
  writeFileSync(`${out}/${name}.result`, blocks[1]);
  hashes[name] = hash;
}
writeFileSync(`${out}/hashes.json`, `${JSON.stringify(hashes, null, 2)}\n`);

const single = doc.slice(doc.indexOf("### Fungsi tunggal"), doc.indexOf("### Galat", doc.indexOf("### Fungsi tunggal")));
const calls = [...single.matchAll(/^\| `([^`]+)` \| `([^`]+)` \|$/gm)].map((m) => ({ call: m[1], expect: m[2] }));
if (calls.length !== 29) throw new Error(`Expected 29 single calls, found ${calls.length}`);
writeFileSync(`${out}/functions.json`, `${JSON.stringify(calls, null, 2)}\n`);

const code = /```js\n([\s\S]*?)```/.exec(doc)?.[1];
if (!code?.includes("export function run(text)")) throw new Error("The reference engine is missing");
const header = "// The reference engine, copied from docs/04 section 10 by extract.mjs. Tests compare the product engines with it.\n";
writeFileSync(`${out}/reference.mjs`, header + code);
console.log(`${names.length} vectors, ${calls.length} single calls, reference engine ${code.split("\n").length} lines`);
