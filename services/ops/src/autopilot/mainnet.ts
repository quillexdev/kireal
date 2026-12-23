import { settings } from "@kireal/db";
import { and, eq, ne, sql } from "drizzle-orm";
import { contractsDeploy } from "../commands/contracts-deploy.ts";
import type { OpsContext } from "../context.ts";
import { deploymentTx } from "../lib/deployment.ts";
import { runCanary } from "./canary.ts";
import { checkNodes, type GateItem, itemOf } from "./gate.ts";
import { readPeer, requireGate } from "./peer.ts";
import { publish } from "./publish.ts";
import type { Attempt, Step } from "./steps.ts";
import { runSuites, type StepTools, waitForFunds } from "./testnet.ts";

const MINUTE = 60_000;
/** These only read, so they can run against the real network. */
const SUITES = ["api", "web", "content"];

/** The second half of docs/15 section 5. Only the first step does something before the gate has passed. */
export function mainnetSteps(context: OpsContext, { funds, runSuite, refill }: StepTools): Step[] {
  const { env, log } = context;
  return [
    { id: "M1", attempts: 3, everyCommit: true, run: waitForGate },
    {
      id: "M2",
      attempts: Number.POSITIVE_INFINITY,
      everyCommit: false,
      // The owner's funds are the permission to deploy.
      run: (attempt) => waitForFunds(attempt, funds),
    },
    {
      id: "M3",
      attempts: 3,
      everyCommit: true,
      async run(attempt) {
        await requireGate(context);
        const { passed } = await contractsDeploy(context, []);
        if (!passed) throw new Error("The contracts on the chain aren't the ones that were tested");
        await attempt.keep({
          note: "The contracts are there, and their source is being published",
          tx: deploymentTx(context) ?? attempt.detail.tx ?? null,
        });
        await publish(attempt, context);
      },
    },
    {
      id: "M4",
      attempts: 3,
      everyCommit: true,
      async run(attempt) {
        await refill();
        await attempt.keep({ note: "Locking a little WETH through the website" });
        await attempt.keep(await runCanary(context, attempt.wait));
      },
    },
    {
      id: "M5",
      attempts: 3,
      everyCommit: false,
      async run(attempt) {
        await openLocks(context);
        await runSuites(attempt, SUITES, runSuite);
      },
    },
  ];

  /**
   * Checks what only this environment can check, tells the other one, and waits until it says that everything has
   * passed for this version.
   */
  async function waitForGate(attempt: Attempt): Promise<void> {
    const items = new Map((attempt.detail.items as GateItem[] | undefined)?.map((item) => [item.id, item]));
    const passed = (id: GateItem["id"]) => items.get(id)?.passed === true;
    const keep = (item: GateItem) => {
      items.set(item.id, item);
      return attempt.keep({ items: [...items.values()] });
    };
    for (;;) {
      const peer = await readPeer(context).catch((err) => {
        context.life.signal.throwIfAborted();
        log.warn({ err }, "couldn't ask how far the test network is");
        return null;
      });
      if (!passed("nodes")) await keep(await checkNodes(context));
      let note = "The test network's autopilot doesn't answer";
      if (peer && peer.commit !== env.APP_COMMIT) note = "The test network runs another version";
      else if (peer?.gate.passed) return attempt.keep({ note: "Every check has passed for this version" });
      else if (peer) {
        // Late enough to be about the chain as it is now, and early enough to be done when the 24 hours are over.
        const isTested = peer.testnet.steps.some(({ id, state }) => id === "T6" && state === "done");
        if (isTested && !passed("live")) {
          await attempt.keep({ note: "Making reports about 60 real tokens" });
          const failed = await runSuite("reports-live");
          if (failed.length > 0) throw new Error(`Reports about real tokens: ${failed.join(", ")} failed`);
          await keep(itemOf("live", true, "They passed again with other tokens"));
        }
        note = "The checks on the test network haven't all passed yet";
      }
      await attempt.wait(note, MINUTE);
    }
  }
}

/** Shows the locks and anchors to everybody. The moment counts for the limit of docs/13 section 5, so it never moves. */
async function openLocks({ database: { db } }: OpsContext): Promise<void> {
  await db
    .insert(settings)
    .values({ key: "locks_open", value: true })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: true, updatedAt: new Date() },
      setWhere: and(eq(settings.key, "locks_open"), ne(settings.value, sql`'true'::jsonb`)),
    });
}
