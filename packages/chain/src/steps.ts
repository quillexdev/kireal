/** How long work on the processor may take before something else gets a turn. */
const TURN_MS = 20;

/** Like `map`, but other work can go on in between. A server still answers while it hashes, or sells in many pools. */
export async function inSteps<T, U>(items: readonly T[], convert: (item: T, index: number) => U): Promise<U[]> {
  const results: U[] = [];
  let started = performance.now();
  for (const [i, item] of items.entries()) {
    if (performance.now() - started > TURN_MS) {
      await new Promise((turn) => setTimeout(turn, 0));
      started = performance.now();
    }
    results.push(convert(item, i));
  }
  return results;
}
