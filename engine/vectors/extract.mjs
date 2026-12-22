// Writes the canonical vectors from docs/04 section 11, and the reference engine from section 10, exactly as they
// appear in the specification. Run from the repository root: node engine/vectors/extract.mjs
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const doc = readFileSync("docs/04-FINANCIAL-ENGINE.md", "utf8");
if (doc.includes("\r")) throw new Error("docs/04 must use LF line endings");
const out = "engine/vectors";
mkdirSync(out, { recursive: true });
const writeJson = (name, value) => writeFileSync(`${out}/${name}.json`, `${JSON.stringify(value, null, 2)}\n`);

// --------------------------------------------------------------------------------------------------------- whole reports

const names = ["S1", "S2", "S3", "S4", "S5", "S6", "S7"];
const hashes = {};
const snapshots = {};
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
  snapshots[name] = blocks[0];
}
writeJson("hashes", hashes);

// ----------------------------------------------------------------------------------------------------- single functions

const M = 2n ** 256n - 1n, E18 = 10n ** 18n, Y0 = 1_073_000_191n * E18;
const P0 = 79228162514264337593543950336n, P60 = 78990846045029531151608375686n; // the prices of the ticks 0 and -60
const bought = `1990000000000000000 539196075879396984924623116 ${E18 * Y0} 100 ${E18}`; // the curve after "curveBuy(1 ETH)"
/** Calls whose text in the specification uses names or units. The others only have plain numbers. */
const spelled = {
  "mulDiv(M,M-1,M)": `mulDiv ${M} ${M - 1n} ${M}`,
  "mulDiv(M,2,1)": `mulDiv ${M} 2 1`,
  "amount0Delta(tick -60,0,1e18,up)": `amount0Delta ${P60} ${P0} ${E18} true`,
  "amount0Delta(tick -60,0,1e18,down)": `amount0Delta ${P60} ${P0} ${E18} false`,
  "amount1Delta(tick -60,0,1e18,up)": `amount1Delta ${P60} ${P0} ${E18} true`,
  "swapStep(tick 0 -> -60, L 1e18, in 1e15, fee 3000)": `swapStep ${P0} ${P60} ${E18} ${10n ** 15n} 3000`,
  "swapStep(tick 0 -> -60, L 1e18, in 1e18, fee 3000)": `swapStep ${P0} ${P60} ${E18} ${E18} 3000`,
  "curveBuy(1 ETH)": `curveBuy ${E18} ${Y0} ${E18 * Y0} 100 ${E18}`,
  "curveSell(all)": `curveSell ${bought} 533804115120603015075376884`,
  "curveSell(all+1)": `curveSell ${bought} 533804115120603015075376885`,
};
const single = doc.slice(doc.indexOf("### Fungsi tunggal"), doc.indexOf("### Galat", doc.indexOf("### Fungsi tunggal")));
const calls = [...single.matchAll(/^\| `([^`]+)` \| `([^`]+)` \|$/gm)].map(([, call, expect]) => ({
  call,
  // The same call as one line of plain numbers. `kireal math` and `kireal_engine math` take it like this.
  run: spelled[call] ?? [/^\w+/.exec(call)[0], ...call.slice(call.indexOf("(")).match(/-?\d+/g)].join(" "),
  expect,
}));
if (calls.length !== 29) throw new Error(`Expected 29 single calls, found ${calls.length}`);
if (Object.keys(spelled).some((call) => !calls.some((c) => c.call === call))) throw new Error("A call has another name now");
writeJson("functions", calls);

// ------------------------------------------------------------------------------------------------------- refused files

const { S1, S2, S4 } = snapshots;
/** `text` with one part replaced. That part has to be there. */
const change = (text, from, to) => {
  const changed = text.replace(from, to);
  if (changed === text) throw new Error(`${from} isn't in the snapshot`);
  return changed;
};
const excluded = (amount) => change(change(S1, "\np,", `\nx,0x000000000000000000000000000000000000dead,burn,${amount}\np,`), "end,2", "end,3");
const errors = [
  ["no final line feed", S1.slice(0, -1), "BAD_ENCODING"],
  ["an empty file", "", "BAD_ENCODING"],
  ["a carriage return", S1.replaceAll("\n", "\r\n"), "BAD_ENCODING"],
  ["another file type", change(S1, "kireal-snapshot", "kireal-result"), "BAD_HEADER"],
  ["another version", change(S1, "snapshot,1", "snapshot,2"), "BAD_VERSION"],
  ["a leading zero in the supply", change(S1, "supply,", "supply,0"), "BAD_NUMBER"],
  ["a supply of 2^256", change(S1, /supply,\d+/, `supply,${1n << 256n}`), "BAD_NUMBER"],
  ["a checksummed address", change(S1, "0x1111111111111111111111111111111111111111", "0x111111111111111111111111111111111111111A"), "BAD_ADDRESS"],
  ["an unknown row", change(S1, "i,-887200", "z,-887200"), "BAD_LINE"],
  ["a fee of 100%", change(S1, ",10000,200,1", ",1000000,200,1"), "BAD_LINE"],
  ["a tick spacing of zero", change(S1, ",10000,200,1", ",10000,0,1"), "BAD_LINE"],
  ["a price at the lower limit", change(S1, "250478961935618224900932327", "4295128739"), "BAD_PRICE"],
  ["a tick on the wrong side of the price", change(S1, "i,-887200", "i,-115000"), "BAD_ORDER"],
  ["excluded rows out of order", change(S2, "0x8888888888888888888888888888888888888888,lock", "0x0000000000000000000000000000000000000001,lock"), "BAD_ORDER"],
  ["quotes out of order", change(S4, "q,10,9700000000000000\nq,50,48000000000000000", "q,50,48000000000000000\nq,10,9700000000000000"), "BAD_ORDER"],
  ["a quote for an unknown size", change(S4, "q,10,", "q,11,"), "BAD_ORDER"],
  ["a wrong count at the end", change(S1, "end,2", "end,3"), "BAD_END"],
  ["a line after the end", `${S1}end,2\n`, "BAD_END"],
  ["no pools", `${S1.split("\n").slice(0, 6).join("\n")}\nend,0\n`, "BAD_POOLS"],
  ["more excluded than the supply", excluded("1000000000000000000000001"), "SUPPLY_MISMATCH"],
  ["everything excluded", excluded("1000000000000000000000000"), "NOTHING_SELLABLE"],
  ["more liquidity removed than there is", change(S1, "i,-887200,1000000000000000000000", "i,-115200,1000000000000000000001"), "BAD_LIQUIDITY"],
  ["an amount that a signed 256-bit integer can't hold", change(S1, /supply,\d+/, `supply,${1n << 255n}`), "OVERFLOW"],
].map(([name, snapshot, code]) => ({ name, code, snapshot }));
writeJson("errors", errors);

// ---------------------------------------------------------------------------------------------------- reference engine

const code = /```js\n([\s\S]*?)```/.exec(doc)?.[1];
if (!code?.includes("export function run(text)")) throw new Error("The reference engine is missing");
const header = "// The reference engine, copied from docs/04 section 10 by extract.mjs. Tests compare the product engines with it.\n";
writeFileSync(`${out}/reference.mjs`, header + code);
console.log(`${names.length} reports, ${calls.length} single calls, ${errors.length} refused files, reference engine ${code.split("\n").length} lines`);
