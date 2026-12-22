// Random but repeatable snapshots. The same seed always gives the same file, in every engine's tests.
import { sqrtPriceAtTick } from "./reference.mjs";

const MIN_TICK = -887272, MAX_TICK = 887272;
const SIZES = [10, 50, 100, 500, 1000, 2500, 5000, 10000];

/** The sfc32 generator, with helpers for big integers. */
export function random(seed) {
  let a = 0x9e3779b9, b = 0x243f6a88, c = seed >>> 0, d = Math.floor(seed / 2 ** 32) + 1;
  const u32 = () => {
    const t = (a + b + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = ((c << 21) | (c >>> 11)) + t | 0;
    return t >>> 0;
  };
  for (let i = 0; i < 15; i++) u32();
  const unit = () => u32() / 2 ** 32;
  const int = (low, high) => low + Math.floor(unit() * (high - low + 1));
  const bits = (n) => { let v = 0n; for (let i = 0; i < n; i += 32) v = (v << 32n) | BigInt(u32()); return n > 0 ? v & ((1n << BigInt(n)) - 1n) : 0n; };
  return {
    int, bits, unit,
    chance: (p) => unit() < p,
    pick: (list) => list[int(0, list.length - 1)],
    /** Any size up to `max` bits is equally likely, so small and large values both appear. */
    sized: (max, min = 0) => { const n = int(min, max); return n === 0 ? 0n : (1n << BigInt(n - 1)) | bits(n - 1); },
    below: (limit) => (limit <= 0n ? 0n : bits(limit.toString(2).length + 16) % limit),
    hex: (bytes) => `0x${Array.from({ length: bytes }, () => int(0, 255).toString(16).padStart(2, "0")).join("")}`,
  };
}

/** A pool whose ticks are consistent with its liquidity, except for a few that are broken on purpose. */
function pool(r, wide) {
  const down = r.chance(0.5);
  const spacing = r.pick([1, 1, 10, 10, 60, 60, 200, 200, 2000, 7, 100, 16383, 32767]);
  const reach = wide ? 887000 : r.pick([2000, 50000, 300000]);
  const tick = r.int(-reach, reach);
  const low = sqrtPriceAtTick(tick), high = sqrtPriceAtTick(tick + 1);
  const exact = r.chance(0.2);
  const price = exact ? low : low + r.below(high - low);
  // A sale that stopped exactly on a tick leaves the pool one tick lower than its price.
  const current = exact && r.chance(0.5) ? tick - 1 : tick;
  let liquidity = r.chance(0.1) ? 0n : r.sized(110, 20);
  const start = liquidity;
  const count = r.pick([0, 1, 1, 2, 3, 5, 8, 20, wide ? 120 : 40]);
  const gap = r.pick([1, 3, 40, 300, 2000]);
  const rows = [];
  let at = down ? Math.floor(current / spacing) : Math.floor(current / spacing) + 1;
  for (let i = 0; i < count; i++) {
    if (i > 0 || r.chance(0.6)) at += (down ? -1 : 1) * r.int(i > 0 ? 1 : 0, gap);
    const t = at * spacing;
    if (t < MIN_TICK || t > MAX_TICK || t < -887272 || (down ? t > current : t <= current)) break;
    const next = r.chance(0.15) || i === count - 1 ? 0n : r.sized(110, 20);
    let net = down ? liquidity - next : next - liquidity;
    if (r.chance(0.003)) net = down ? liquidity + 1n + r.sized(60) : -(liquidity + 1n + r.sized(60));
    rows.push([t, net]);
    liquidity = next;
  }
  rows.sort((x, y) => x[0] - y[0]);
  const kind = r.pick(["v3", "v4"]);
  const fee = r.pick([0, 100, 500, 3000, 3000, 10000, 3997, 999999, r.int(0, 999999)]);
  return { key: kind, id: r.hex(kind === "v3" ? 20 : 32), text: (id) => [`p,${kind},${id},${down ? 1 : 0},${price},${current},${start},${fee},${spacing},${rows.length}`, ...rows.map(([t, n]) => `i,${t},${n}`)] };
}

/**
 * One snapshot file. With `extreme`, amounts go up to 256 bits and prices to the edges, so that engines also have to
 * agree on when to refuse. The reference engine doesn't check 256-bit sums, so it is only compared without `extreme`.
 */
export function randomSnapshot(seed, { extreme = false } = {}) {
  const r = random(seed);
  const wide = extreme || r.chance(0.1);
  const pools = Array.from({ length: r.pick([0, 1, 1, 1, 2, 2, 3, 4, wide ? 8 : 5]) }, () => pool(r, wide));
  const hooked = Array.from({ length: pools.length === 0 ? r.pick([0, 1, 2]) : r.pick([0, 0, 0, 1, 2]) }, () => {
    const t = r.int(-300000, 300000);
    const sizes = SIZES.filter(() => r.chance(0.7));
    let out = r.sized(80);
    return { id: r.hex(32), text: (id) => [`h,${id},${r.int(0, 1)},${sqrtPriceAtTick(t) + 1n},${sizes.length}`, ...sizes.map((s) => `q,${s},${(out += r.sized(70))}`)] };
  });
  const supply = r.chance(0.05) ? r.sized(8) : r.sized(extreme ? 256 : 120, extreme ? 1 : 30);
  let left = supply;
  const rows = [];
  const holders = Array.from({ length: r.pick([0, 0, 1, 2, 4]) }, () => r.hex(20)).sort();
  for (const h of holders) {
    const amount = r.chance(0.01) ? supply + 1n : r.chance(0.01) ? left : r.below(left / 2n + 1n);
    left -= amount;
    rows.push(`x,${h},${r.pick(["burn", "pool", "lock"])},${amount}`);
  }
  pools.sort((x, y) => (x.key + x.id < y.key + y.id ? -1 : 1));
  hooked.sort((x, y) => (x.id < y.id ? -1 : 1));
  for (const p of pools) rows.push(...p.text(p.id));
  for (const h of hooked) rows.push(...h.text(h.id));
  return [
    "kireal-snapshot,1", "chain,46630", `block,${r.int(1, 2 ** 31)},${r.int(1.7e9, 1.9e9)}`,
    `token,${r.hex(20)},${r.int(0, 36)}`, `quote,0x${"0".repeat(40)},18`, `supply,${supply}`, ...rows, `end,${rows.length}`,
  ].join("\n") + "\n";
}

/** Damages one snapshot in one way. Engines must give the same error code, or the same result if it's still valid. */
export function brokenSnapshot(seed) {
  const r = random(seed ^ 0x5bd1e995);
  const text = randomSnapshot(seed);
  const lines = text.slice(0, -1).split("\n");
  const n = r.int(0, lines.length - 1);
  const fields = lines[n].split(",");
  const f = r.int(0, fields.length - 1);
  const swap = (value) => { fields[f] = value; lines[n] = fields.join(","); return `${lines.join("\n")}\n`; };
  switch (r.int(0, 13)) {
    case 0: return text.slice(0, -1);
    case 1: return text.slice(0, r.int(1, text.length - 1));
    case 2: lines.splice(n, 1); return `${lines.join("\n")}\n`;
    case 3: lines.splice(n, 0, lines[n]); return `${lines.join("\n")}\n`;
    case 4: return swap("");
    case 5: return swap(`0${fields[f]}`);
    case 6: return swap(`-${fields[f]}`);
    case 7: return swap("9".repeat(r.int(1, 90)));
    case 8: return swap((1n << BigInt(r.pick([24, 128, 160, 255, 256]))).toString());
    case 9: return swap(fields[f].toUpperCase());
    case 10: lines[n] += ","; return `${lines.join("\n")}\n`;
    case 11: return `${text}\n`;
    case 12: { const at = r.int(0, text.length - 2); return `${text.slice(0, at)}${r.pick(["\r", "\t", " ", "é", "x", "0", "-"])}${text.slice(at + 1)}`; }
    default: { const m = r.int(0, lines.length - 1); [lines[n], lines[m]] = [lines[m], lines[n]]; return `${lines.join("\n")}\n`; }
  }
}
