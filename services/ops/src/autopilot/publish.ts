import type { OpsContext } from "../context.ts";
import { isPublished, publishSources } from "../lib/sources.ts";
import { type Attempt, reasonOf } from "./steps.ts";

/** Ten attempts within 24 hours, the first ones close together (docs/15 section 5). In minutes. */
const PAUSES = [1, 5, 15, 60, 120, 240, 240, 300, 360];

/** Shows the source of the three contracts where people look for it. Both places can be away for hours. */
export async function publish(attempt: Attempt, context: OpsContext): Promise<void> {
  if (!context.env.EXPLORER_URL) return attempt.keep({ note: "A private network has no block explorer" });
  for (;;) {
    const failures = Number(attempt.detail.failures ?? 0);
    let reason: string;
    try {
      const sources = await publishSources(context);
      const missing = sources.filter((source) => !isPublished(source));
      if (missing.length === 0) {
        const places = sources.every(({ explorer }) => explorer)
          ? "The block explorer and Sourcify show"
          : "Sourcify shows";
        return attempt.keep({ note: `${places} the source of all three contracts` });
      }
      reason = `Not shown yet: ${missing.map(({ name }) => name).join(", ")}`;
    } catch (error) {
      context.life.signal.throwIfAborted();
      reason = reasonOf(error);
    }
    const pause = PAUSES[failures];
    if (pause === undefined) throw new Error(reason);
    await attempt.keep({ failures: failures + 1 });
    await attempt.wait(reason, pause * 60_000);
  }
}
