import { launchSteps, opsRuns, settings } from "@kireal/db";
import { LAUNCH_KEY } from "@kireal/service-shared/launch";
import { sleep } from "@kireal/service-shared/shutdown";
import { and, desc, eq, inArray } from "drizzle-orm";
import { Autopilot } from "../autopilot/autopilot.ts";
import { runCanary } from "../autopilot/canary.ts";
import { Funds, mainnetCost, testnetCost } from "../autopilot/funds.ts";
import { gateItems } from "../autopilot/gate.ts";
import { requireGate } from "../autopilot/peer.ts";
import type { Command } from "../context.ts";

// The commands around the launch (docs/11 section 4). The autopilot itself is in autopilot.ts.

/** status: how far the launch is, and what is open. */
export const status: Command = async ({ database: { db } }) => {
  const rows = await db
    .select()
    .from(settings)
    .where(inArray(settings.key, [LAUNCH_KEY, "site_open", "locks_open", "hidden_locks"]));
  const steps = await db.select().from(launchSteps).orderBy(launchSteps.id);
  return { passed: true, summary: { ...Object.fromEntries(rows.map(({ key, value }) => [key, value])), steps } };
};

/** launch-reset <step>: lets a step that needed an agent try again. The autopilot notices it by itself. */
export const launchReset: Command = async ({ database: { db } }, [id = ""]) => {
  const reset = await db
    .update(launchSteps)
    .set({ state: "pending" })
    .where(and(eq(launchSteps.id, id), eq(launchSteps.state, "needs_agent")))
    .returning({ id: launchSteps.id });
  if (reset.length === 0) throw new Error(`Step "${id}" doesn't need an agent. Usage: launch-reset <step>`);
  return { passed: true, summary: { reset: id } };
};

/** estimate-funding: how much ETH the Treasury still needs here (docs/10 section 7). */
export const estimateFunding: Command = async (context) => {
  const { client, env, log, wallets } = context;
  const address = wallets.treasury.account.address;
  const funds = new Funds(
    {
      balance: () => client.getBalance({ address }),
      cost: () => (env.APP_ENV === "production" ? mainnetCost(context) : testnetCost(context, { suites: true })),
    },
    log,
  );
  await funds.refresh();
  const { asked, balance, areEnough } = funds;
  return { passed: asked > 0n, summary: { address, asked, balance, areEnough } };
};

/** gate-mainnet: the checks of docs/12 section 7 as they stand now. It changes nothing. */
export const gateMainnet: Command = async (context) => {
  const pilot = new Autopilot(context);
  await pilot.load();
  const items = await gateItems(context, pilot.seen());
  return { passed: items.every(({ passed }) => passed), summary: { items } };
};

/** canary: tries the deployed contracts with a small amount, as the autopilot does in step M4. */
export const canary: Command = async (context) => {
  await requireGate(context);
  const { life, log } = context;
  const summary = await runCanary(context, async (note, ms) => {
    log.info(note);
    await sleep(ms, life.signal);
    life.signal.throwIfAborted();
  });
  return { passed: true, summary };
};

/**
 * open-site: shows the whole website to everybody. Before that, the suite with real tokens must have passed for this
 * version. Locks and anchors stay closed until the autopilot opens them.
 */
export const openSite: Command = async ({ database: { db }, env }) => {
  const [latest] = await db
    .select()
    .from(opsRuns)
    .where(and(eq(opsRuns.command, "acceptance"), eq(opsRuns.commit, env.APP_COMMIT), eq(opsRuns.passed, true)))
    .orderBy(desc(opsRuns.startedAt))
    .limit(100)
    .then((runs) => runs.filter(({ summary }) => typeof summary === "object" && summary && "reports-live" in summary));
  if (!latest) throw new Error("The suite reports-live hasn't passed for this version yet");
  const row = { key: "site_open", value: true };
  await db
    .insert(settings)
    .values(row)
    .onConflictDoUpdate({ target: settings.key, set: { value: true, updatedAt: new Date() } });
  return { passed: true, summary: { open: true, because: latest.id } };
};
