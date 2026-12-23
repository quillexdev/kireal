import type { OpsContext } from "../context.ts";
import { isPublished, type PublishedSource, publishSources, type SourceOptions } from "../lib/sources.ts";
import { type Attempt, reasonOf } from "./steps.ts";

/** Ten tries within 24 hours, the first ones close together (docs/15 section 5). In minutes. */
const PAUSES = [1, 5, 15, 60, 120, 240, 240, 300, 360];
const DAY = 24 * 60;

interface PublishOptions extends SourceOptions {
  /** Whether it goes on once a day after the ten tries. Otherwise it fails then. */
  readonly forever?: boolean;
}

/** Shows the source of the three contracts where people look for it. Both places can be away for hours. */
export async function publish(
  attempt: Attempt,
  context: OpsContext,
  { forever = false, ...options }: PublishOptions = {},
): Promise<void> {
  if (!context.env.EXPLORER_URL) return attempt.keep({ note: "A private network has no block explorer" });
  for (;;) {
    const failures = Number(attempt.detail.failures ?? 0);
    let reason: string;
    try {
      const sources = await publishSources(context, options);
      const missing = sources.filter((source) => !isPublished(source));
      if (missing.length === 0) return attempt.keep({ note: whereTheyAre(sources) });
      reason = `Not shown yet: ${missing.map(({ name }) => name).join(", ")}`;
    } catch (error) {
      context.life.signal.throwIfAborted();
      reason = reasonOf(error);
    }
    const note = `The sources aren't confirmed yet. ${reason}`;
    const pause = PAUSES[failures] ?? (forever ? DAY : null);
    if (pause === null) throw new Error(note);
    await attempt.keep({ failures: failures + 1 });
    await attempt.wait(note, pause * 60_000);
  }
}

const whereTheyAre = (sources: readonly PublishedSource[]) =>
  sources.every(({ explorer }) => explorer)
    ? "The block explorer and Sourcify show the source of all three contracts"
    : "Sourcify has the source of all three contracts. The block explorer doesn't answer programs, so it couldn't be asked";
