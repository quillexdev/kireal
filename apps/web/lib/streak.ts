/** The field that a streak is drawn in. It's stretched to whatever size the picture has, which keeps every share. */
export const FIELD = 1_000;
const ROWS = 44;
/** How uneven the end of a streak is, on both sides of its middle. */
const REACH = 95;

export interface Streak {
  readonly path: string;
  /** Up to here every row is filled. */
  readonly solid: number;
  /** Nothing is filled beyond this. */
  readonly end: number;
}

/** Numbers between 0 and 1 that follow from a report's hash, so each report always has the same streak. */
function randomFrom(hash: string): () => number {
  const digits = hash.replace(/^0x/, "").padEnd(32, "7");
  let [a = 1, b = 2, c = 3, d = 4] = [0, 8, 16, 24].map((at) => Number.parseInt(digits.slice(at, at + 8), 16) | 0);
  const next = () => {
    const t = (a + b + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = ((c << 21) | (c >>> 11)) + t;
    return (t >>> 0) / 4_294_967_296;
  };
  for (let i = 0; i < 12; i++) next();
  return next;
}

interface Row {
  readonly top: number;
  readonly height: number;
  /** Where the row ends, counted from the middle of all ends. */
  readonly offset: number;
  readonly slant: number;
  /** A speck beyond the end: how far away, how long and how high. */
  readonly speck: { readonly gap: number; readonly length: number; readonly part: number } | null;
}

/**
 * A stroke from the left edge with an uneven end. Its area is exactly `share` of the field: whatever a row or a speck
 * adds at one place is missing at another.
 */
export function streakFor(hash: string, share: number): Streak {
  const area = Math.min(1, Math.max(0, share)) * FIELD;
  if (area === 0) return { path: "", solid: 0, end: 0 };
  if (area >= FIELD) return { path: `M0 0H${FIELD}V${FIELD}H0Z`, solid: FIELD, end: FIELD };

  const random = randomFrom(hash);
  const weights = Array.from({ length: ROWS }, () => 0.45 + random());
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const waves = Array.from({ length: 7 }, () => 2 * random() - 1);
  const waveAt = (y: number) => {
    const place = (y / FIELD) * (waves.length - 1);
    const from = Math.min(waves.length - 2, Math.floor(place));
    const turn = (1 - Math.cos((place - from) * Math.PI)) / 2;
    return (waves[from] as number) * (1 - turn) + (waves[from + 1] as number) * turn;
  };
  let top = 0;
  const rows = weights.map((weight): Row => {
    const height = (weight / total) * FIELD;
    const early = random() < 0.2 ? 14 + 40 * random() : 0;
    const offset = 26 * waveAt(top + height / 2) + 11 * (2 * random() - 1) - early;
    const slant = 3 * (2 * random() - 1);
    const speck =
      random() < 0.24 ? { gap: 4 + 9 * random(), length: 5 + 22 * random(), part: 0.4 + 0.5 * random() } : null;
    const row = { top, height, offset, slant, speck };
    top += height;
    return row;
  });

  // Close to either edge there is less room, so everything gets smaller.
  const scale = Math.min(1, area / REACH, (FIELD - area) / REACH);
  const added = rows.reduce(
    (sum, { height, offset, speck }) => sum + height * (offset + (speck ? speck.length * speck.part : 0)),
    0,
  );
  const middle = area - (scale * added) / FIELD;
  const n = (value: number) => String(Math.round(value * 100) / 100);

  const edge: string[] = [];
  const specks: string[] = [];
  let solid = FIELD;
  let end = 0;
  for (const { top, height, offset, slant, speck } of rows) {
    const at = middle + scale * offset;
    const lean = scale * slant;
    edge.push(`H${n(at + lean)}L${n(at - lean)} ${n(top + height)}`);
    solid = Math.min(solid, at - Math.abs(lean));
    end = Math.max(end, at + Math.abs(lean));
    if (!speck) continue;
    const from = at + Math.abs(lean) + scale * speck.gap;
    const length = scale * speck.length;
    const high = height * speck.part;
    specks.push(`M${n(from)} ${n(top + (height - high) / 2)}h${n(length)}v${n(high)}h${n(-length)}z`);
    end = Math.max(end, from + length);
  }
  return { path: `M0 0${edge.join("")}H0Z${specks.join("")}`, solid: Math.max(0, solid), end: Math.min(FIELD, end) };
}
