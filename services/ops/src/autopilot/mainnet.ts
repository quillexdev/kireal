import { settings } from "@kireal/db";
import { and, eq, ne, sql } from "drizzle-orm";
import { contractsDeploy } from "../commands/contracts-deploy.ts";
import type { CommandResult, OpsContext } from "../context.ts";
import { DEPLOYED, type Deployed, deployments } from "../lib/deployment.ts";
import { runCanary } from "./canary.ts";
import { checkNodes, type GateItem, itemOf } from "./gate.ts";
import { askForVerdict, GateError, realTokensPass, requireGate } from "./peer.ts";
import { publish } from "./publish.ts";
import type { Attempt, Step } from "./steps.ts";
import { refill, runSuites, type StepTools, waitForFunds } from "./testnet.ts";

const MINUTE = 60_000;
/** These only read, so they can run against the real network. */
const SUITES = ["api", "web", "content"];

/** The second half of docs/15 section 5. Only the first step does something before the gate has passed. */
export function mainnetSteps(context: OpsContext, tools: StepTools): Step[] {
  const { funds, runSuite } = tools;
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
      keeps: DEPLOYED,
      async run(attempt) {
        const { passed } = await deployBehindGate(attempt);
        if (!passed) throw new Error("The contracts on the chain aren't the ones that were tested");
        await attempt.keep({
          note: "The contracts are there, and their source is being published",
          ...(await deployments(context, attempt.detail as Deployed)),
        });
        await publish(attempt, context);
      },
    },
    {
      id: "M4",
      attempts: 3,
      everyCommit: true,
      async run(attempt) {
        await refill(attempt, tools, { isBeginning: true });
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
   * passed for this version. A node, an autopilot or a database that doesn't answer is only waited for. Wrong reports
   * are a failure.
   */
  async function waitForGate(attempt: Attempt): Promise<void> {
    const items = new Map((attempt.detail.items as GateItem[] | undefined)?.map((item) => [item.id, item]));
    const passed = (id: GateItem["id"]) => items.get(id)?.passed === true;
    const keep = (item: GateItem) => {
      items.set(item.id, item);
      return attempt.keep({ items: [...items.values()] });
    };
    for (;;) {
      if (passed("live") && !(await untilAllowed(attempt, () => realTokensPass(context)))) {
        await keep(itemOf("live", false, "The newest run of them didn't pass"));
      }
      const { launch, missing } = await askForVerdict(context);
      // Late enough to be about the chain as it is now, and early enough to be done when the 24 hours are over.
      const isTested = launch?.testnet.steps.some(({ id, state }) => id === "T6" && state === "done") ?? false;
      const isDue = isTested && !passed("live");
      // Without both nodes, the reports would fail for no real reason.
      if (isDue || !passed("nodes")) await keep(await checkNodes(context));
      if (isDue && passed("nodes")) {
        await attempt.keep({ note: "Making reports about 60 real tokens" });
        const failed = await runSuite("reports-live");
        if (failed.length === 0) {
          await keep(itemOf("live", true, "They passed again with other tokens"));
          // They take minutes, so what the test network said before them doesn't count any more.
          continue;
        }
        // A node that goes away in the middle makes them fail too. Then all of them are made again when it's back.
        await keep(await checkNodes(context));
        if (passed("nodes")) throw new Error(`Reports about real tokens: ${failed.join(", ")} failed`);
      }
      const reasons = [];
      if (!passed("nodes")) reasons.push(`The two nodes: ${items.get("nodes")?.detail}`);
      if (missing !== null) reasons.push(missing);
      else if (!passed("live")) reasons.push("The reports about real tokens haven't passed yet");
      if (reasons.length === 0) return attempt.keep({ note: "Every check has passed for this version" });
      await attempt.wait(reasons.join(". "), MINUTE);
    }
  }

  /** Puts the contracts on mainnet. */
  function deployBehindGate(attempt: Attempt): Promise<CommandResult> {
    return untilAllowed(attempt, async () => {
      await requireGate(context);
      await attempt.keep({ note: null });
      return contractsDeploy(context, []);
    });
  }

  /** As long as the checks don't allow something, or can't be asked, it waits for them. That's no failure. */
  async function untilAllowed<T>(attempt: Attempt, act: () => Promise<T>): Promise<T> {
    for (;;) {
      try {
        return await act();
      } catch (error) {
        if (!(error instanceof GateError)) throw error;
        await attempt.wait(error.message, MINUTE);
      }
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
