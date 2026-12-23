// The heaviest snapshot that the format allows: 8 pools with 20,000 ticks each, and every size crosses all of them. It
// needs nothing else from this repo, so that it can also be made inside a container.

export const POOLS = 8;
export const TICKS = 20_000;
/** The square roots of the prices at the ticks 500,000 and -500,000. */
export const HIGH = 5697689776495288729098254600827762987878n;
export const LOW = 1101692437043807371n;
const TICK = 500_000;
const STEP = 69;

/**
 * Every pool starts at a high price, seen from the token being sold, and has ticks down to the end of the range. Even
 * the smallest size is more than all of them can absorb. A higher start or more supply would overflow the face value.
 */
export function heaviest() {
  const rows = [];
  for (let n = 0; n < POOLS; n++) {
    const down = n % 2 === 0;
    const kind = n < POOLS / 2 ? "v3" : "v4";
    const id = `0x${String(n + 1).padStart(kind === "v3" ? 40 : 64, "0")}`;
    const price = (down ? HIGH : LOW) + 1n;
    rows.push(`p,${kind},${id},${down ? 1 : 0},${price},${down ? TICK : -TICK},${1n << 100n},3000,1,${TICKS}`);
    const lowest = down ? -885_000 : 885_000 - (TICKS - 1) * STEP;
    for (let i = 0; i < TICKS; i++) {
      // One of each pair of ticks takes away what the other one added.
      const net = (1n << 90n) + BigInt(((i >> 1) * 48_271 + n) % 1_000_003);
      rows.push(`i,${lowest + i * STEP},${i % 2 === 0 ? net : -net}`);
    }
  }
  const head = ["kireal-snapshot,1", "chain,4663", "block,1,1700000000", `token,0x${"1".repeat(40)},18`];
  const quote = `quote,0x${"0".repeat(40)},18`;
  return `${[...head, quote, `supply,${1n << 180n}`, ...rows, `end,${rows.length}`].join("\n")}\n`;
}
