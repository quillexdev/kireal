import type { Status } from "../../lib/api";

type Service = Status["services"][number];

/** What a visitor notices if a service isn't all right. */
const EFFECTS: Record<Service["name"], Record<"delayed" | "down", string>> = {
  api: { delayed: "Numbers can be a few minutes old.", down: "Numbers can be old or missing." },
  indexer: {
    delayed: "New locks, anchors and pools take longer to show up.",
    down: "New locks, anchors and pools don't show up for now.",
  },
  reporter: {
    delayed: "New reports take longer than usual.",
    down: "There are no new reports for now. Earlier ones still work.",
  },
};
export const LOCKS_GO_ON = "Locks are on the chain, and keep working without Kireal's servers.";

export interface Summary {
  readonly title: string;
  readonly text: string;
}
/** How Kireal is doing: one sentence about the whole, and what that means for a visitor. */
export function summaryOf({ services }: Pick<Status, "services">): Summary {
  const down = services.filter(({ state }) => state === "down");
  const delayed = services.filter(({ state }) => state === "delayed");
  if (down.length + delayed.length === 0) {
    return { title: "Everything is working.", text: "Reports, lists of locks and this website are up to date." };
  }
  if (down.length === services.length) {
    return { title: "Kireal is down.", text: `Reports and lists of locks can't be loaded for now. ${LOCKS_GO_ON}` };
  }
  const [worst, state] = down.length > 0 ? [down, "down"] : [delayed, "delayed"];
  return {
    title: worst.length === 1 ? `A part of Kireal is ${state}.` : `Parts of Kireal are ${state}.`,
    text: [...down.map(({ name }) => EFFECTS[name].down), ...delayed.map(({ name }) => EFFECTS[name].delayed)].join(
      " ",
    ),
  };
}
