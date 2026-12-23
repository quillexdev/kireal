import { isNodeTrouble } from "@kireal/chain";
import { contractsDeploy } from "../commands/contracts-deploy.ts";
import { infraDeploy } from "../commands/infra-deploy.ts";
import type { OpsContext } from "../context.ts";
import { lockAudit } from "../jobs/lock-audit.ts";
import { checkKirealContracts } from "../lib/check-kireal.ts";
import { chainClock } from "../lib/clock.ts";
import { deploymentTx } from "../lib/deployment.ts";
import { endOf, locksBy, releaseAll } from "../lib/own-locks.ts";
import type { Funds } from "./funds.ts";
import { gateItems, type Seen } from "./gate.ts";
import { publish } from "./publish.ts";
import type { Attempt, Step } from "./steps.ts";

const MINUTE = 60_000;
const HOUR = 3_600n;
/** How many audits, an hour apart, make up the watch. */
const AUDITS = 24;
/** The suites of step T6. Each one can use what the ones before it have left behind. */
const SUITES = ["reports", "locks", "api", "web", "content"];

/** What the steps need from the autopilot around them. */
export interface StepTools {
  readonly funds: Funds;
  /** Runs one suite and returns the cases that failed. */
  readonly runSuite: (name: string) => Promise<readonly string[]>;
  /** Waits for more funds if they don't cover what is left. */
  readonly refill: () => Promise<void>;
}
interface TestnetTools extends StepTools {
  /** What this environment has seen, for the checks of step T8. */
  readonly seen: () => Seen;
}

/** The first half of docs/15 section 5. Every step can be stopped at any point and started again. */
export function testnetSteps(context: OpsContext, { funds, runSuite, refill, seen }: TestnetTools): Step[] {
  const { client, contracts, env, log, life, wallets } = context;
  return [
    {
      id: "T1",
      attempts: Number.POSITIVE_INFINITY,
      everyCommit: false,
      run: (attempt) => waitForFunds(attempt, funds),
    },
    {
      id: "T2",
      attempts: 3,
      everyCommit: false,
      async run(attempt) {
        // It simulates everything first, and goes on with the next nonce if an earlier process has sent something.
        const { passed } = await contractsDeploy(context, []);
        if (!passed) throw new Error("The contracts on the chain aren't the ones that were tested");
        await attempt.keep({
          note: "KirealMath, KirealLocks and KirealReports",
          tx: deploymentTx(context) ?? attempt.detail.tx ?? null,
        });
      },
    },
    {
      id: "T3",
      attempts: 3,
      everyCommit: true,
      async run(attempt) {
        const checks = await checkKirealContracts(client, contracts, env.CONTRACTS_DIR);
        const failed = checks.filter(({ passed }) => !passed).map(({ id }) => id);
        if (failed.length > 0) throw new Error(`Not as expected: ${failed.join(", ")}`);
        await attempt.keep({ note: `${checks.length} checks of their code, their limits and their math` });
      },
    },
    {
      id: "T4",
      attempts: 5,
      everyCommit: true,
      async run(attempt) {
        await refill();
        const { passed } = await infraDeploy(context, []);
        if (!passed) throw new Error("The copies of Uniswap's contracts don't fit together");
        await attempt.keep({ note: "Uniswap isn't on this network, so Kireal uses copies of its contracts" });
      },
    },
    { id: "T5", attempts: 1, everyCommit: false, run: (attempt) => publish(attempt, context) },
    {
      id: "T6",
      attempts: 3,
      everyCommit: true,
      async run(attempt) {
        await refill();
        await runSuites(attempt, SUITES, runSuite);
      },
    },
    { id: "T7", attempts: 1, everyCommit: true, run: watch },
    {
      id: "T8",
      attempts: Number.POSITIVE_INFINITY,
      everyCommit: true,
      async run(attempt) {
        for (;;) {
          const items = await gateItems(context, seen());
          const failed = items.filter(({ passed }) => !passed).length;
          await attempt.keep({ items, checkedAt: Math.floor(Date.now() / 1_000) });
          if (failed === 0) return attempt.keep({ note: `All ${items.length} checks passed` });
          await attempt.wait(`${failed} of ${items.length} checks haven't passed yet`, MINUTE);
        }
      },
    },
  ];

  /**
   * Compares the locks with Kireal's records every hour for a day, and releases whatever the test locks can pay. In the
   * end, every one of them that has ended must have paid everything.
   */
  async function watch(attempt: Attempt): Promise<void> {
    const clock = await untilAnswered(attempt, () => chainClock(context));
    const now = () => untilAnswered(attempt, clock.now);
    let audits = Number(attempt.detail.audits ?? 0);
    let payments = Number(attempt.detail.payments ?? 0);
    let next = BigInt((attempt.detail.next as string | undefined) ?? (await now()) + HOUR);
    await attempt.keep({ next, note: noteOf(audits, payments) });
    while (audits < AUDITS) {
      const left = next - (await now());
      if (left > 0n) {
        if (clock.skip) await clock.skip(left);
        // The chain's clock counts, and not this one.
        else await attempt.rest(Math.min(Number(left), 600) * 1_000);
        continue;
      }
      const audit = await untilAnswered(attempt, () => lockAudit(context));
      if (!audit.passed) throw new Error("The locks in the contract aren't the ones in Kireal's records");
      const at = await now();
      payments += await untilAnswered(attempt, async () =>
        releaseAll(context, await locksBy(context, wallets.tests), at),
      );
      audits++;
      // After a break there are as many audits as without one.
      next = at + HOUR;
      await attempt.keep({ audits, payments, next, note: noteOf(audits, payments) });
    }
    const at = await now();
    const locks = await untilAnswered(attempt, () => locksBy(context, wallets.tests));
    const ended = locks.filter((lock) => endOf(lock) <= at);
    const unpaid = ended.filter(({ released, total }) => released < total).length;
    if (unpaid > 0) throw new Error(`${unpaid} locks have ended, but they haven't paid everything`);
    const running = locks.length - ended.length;
    await attempt.keep({
      note: `${audits} audits found no difference. All ${ended.length} test locks that have ended paid everything, and ${running} longer ones have paid what was due`,
    });
  }

  /** A node that is away for a while isn't a difference. Anything else is, if it happens again and again. */
  async function untilAnswered<T>(attempt: Attempt, ask: () => Promise<T>): Promise<T> {
    for (let others = 0; ; ) {
      try {
        return await ask();
      } catch (err) {
        life.signal.throwIfAborted();
        if (!isNodeTrouble(err) && ++others > 5) throw err;
        log.warn({ err }, "the watch couldn't look at the locks");
      }
      await attempt.wait("The network doesn't answer. The watch goes on as soon as it does", 2 * MINUTE);
    }
  }
}

const noteOf = (audits: number, payments: number) =>
  `${audits} of ${AUDITS} hourly audits passed. The test locks have paid ${payments} times`;

/** Looks at the balance every minute, and once an hour at the prices. */
export async function waitForFunds(attempt: Attempt, funds: Funds): Promise<void> {
  await funds.refresh({ again: true });
  while (!funds.areEnough) {
    await attempt.wait("The balance is checked every minute", MINUTE);
    await funds.refresh();
  }
  await attempt.keep({ note: null });
}

/** Runs suites one after another. The ones that have passed don't run again after a restart. */
export async function runSuites(
  attempt: Attempt,
  names: readonly string[],
  runSuite: StepTools["runSuite"],
): Promise<void> {
  const passed = new Set((attempt.detail.suites as string[] | undefined) ?? []);
  for (const [i, name] of names.entries()) {
    if (passed.has(name)) continue;
    await attempt.keep({ note: `Suite ${i + 1} of ${names.length}: ${name}` });
    const failed = await runSuite(name);
    if (failed.length > 0) throw new Error(`These cases of the suite "${name}" failed: ${failed.join(", ")}`);
    passed.add(name);
    await attempt.keep({ suites: [...passed] });
  }
  await attempt.keep({ note: `Passed: ${names.join(", ")}` });
}
