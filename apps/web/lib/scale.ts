/** One, two or five times a power of ten, whichever comes next. */
function roundUp(value: bigint): bigint {
  const base = 10n ** BigInt(Math.max(0, value.toString().length - 1));
  for (const step of [1n, 2n, 5n, 10n]) if (value <= step * base) return step * base;
  return value;
}

/** Round numbers from zero up to at most `max`, for the lines behind a chart. */
export function ticksUpTo(max: bigint, wanted = 4): bigint[] {
  if (max <= 0n) return [0n];
  const step = roundUp(max / BigInt(wanted) || 1n);
  const ticks: bigint[] = [];
  for (let at = 0n; at <= max; at += step) ticks.push(at);
  return ticks;
}
