import { launchSteps, settings } from "@kireal/db";
import { LAUNCH_KEY } from "@kireal/service-shared/launch";
import { sleep } from "@kireal/service-shared/shutdown";
import { and, eq, inArray } from "drizzle-orm";
import { Autopilot } from "../autopilot/autopilot.ts";
import { runCanary } from "../autopilot/canary.ts";
import { mainnetFunds, testnetFunds } from "../autopilot/funds.ts";
import { gateItems } from "../autopilot/gate.ts";
import { requireGate } from "../autopilot/peer.ts";
import type { Detail } from "../autopilot/steps.ts";
import type { Command } from "../context.ts";
import { DEPLOYED, type Deployed } from "../lib/deployment.ts";
import { newestRunOf } from "../lib/runs.ts";

// The commands around the launch (docs/11 section 4). The autopilot itself is in autopilot.ts.

/** In this order. The record of the launch is long, so it comes last. */
const SHOWN = ["site_open", "locks_open", "new_locks_paused", "notice", "hidden_locks", LAUNCH_KEY];

/**
 * status: how far the launch is, and what is open. Once the contracts exist, it also prints the file about them that
 * belongs into the repository. The result of a command is one line of the log, and scripts/ops.mjs only shows the
 * beginning of a long one, so the steps get lines of their own.
 */
export const status: Command = async ({ chain: { chainId }, database: { db }, env }) => {
  const rows = await db.select().from(settings).where(inArray(settings.key, SHOWN));
  const steps = await db.select().from(launchSteps).orderBy(launchSteps.id);
  for (const { id, state, detail } of steps) {
    console.log(`${id} ${state.padEnd(11)} ${(detail as Detail).note ?? ""}`.trimEnd());
  }
  const resets = steps.filter(({ state }) => state === "needs_agent").map(({ id }) => `launch-reset ${id}`);
  if (resets.length > 0) console.log(`Once that's solved: ${resets.join(", ")}`);
  // T2 and M3 write it down, and only one of them runs outside the rehearsal.
  const contracts = steps.map(({ detail }) => (detail as Deployed).contracts).find(Boolean);
  // The private chain of the rehearsal has the number of the test network, but its contracts end with it.
  if (contracts && env.APP_ENV !== "rehearsal") {
    console.log(`deployments/${chainId}.json\n${JSON.stringify({ chainId, contracts }, null, 2)}`);
  }
  const shown = SHOWN.flatMap((key) => rows.filter((row) => row.key === key).map(({ value }) => [key, value]));
  return { passed: true, summary: { ...Object.fromEntries(shown), steps } };
};

/**
 * launch-reset <step>: lets a step that needed an agent start from nothing. The autopilot notices it by itself, or finds
 * it when it starts the next time.
 */
export const launchReset: Command = async ({ database: { db }, log }, [id = ""]) => {
  const stuck = await db.select().from(launchSteps).where(eq(launchSteps.state, "needs_agent")).orderBy(launchSteps.id);
  const step = stuck.find((step) => step.id === id);
  if (!step) {
    const names = stuck.map((step) => step.id).join(", ");
    throw new Error(
      `Usage: launch-reset <step>. ${names ? `These need an agent: ${names}` : "No step needs an agent"}`,
    );
  }
  // A contract is only deployed once, and later there may be no node that still knows which transaction did that.
  // Everything else that a step has written down is about the attempts that failed.
  const before = step.detail as Deployed;
  const detail = Object.fromEntries(DEPLOYED.flatMap((name) => (before[name] ? [[name, before[name]]] : [])));
  await db
    .update(launchSteps)
    .set({ state: "pending", attempt: 0, detail, startedAt: null, finishedAt: null })
    .where(and(eq(launchSteps.id, id), eq(launchSteps.state, "needs_agent")));
  log.info({ step: id }, "the autopilot starts this step again by itself. The page /launch shows how it goes");
  return { passed: true, summary: { reset: id, kept: Object.keys(detail) } };
};

/**
 * estimate-funding: how much ETH this environment needs and has (docs/10 section 7), counted as on the launch page. On a
 * test network, one round of all suites is always part of it.
 */
export const estimateFunding: Command = async (context) => {
  const { address } = context.wallets.treasury.account;
  const funds = context.env.APP_ENV === "production" ? mainnetFunds(context) : testnetFunds(context, () => false);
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
 * open-site: shows the whole website to everybody. Before that, the newest run of the suite with real tokens must have
 * passed for this version. Locks and anchors stay closed until the autopilot opens them.
 */
export const openSite: Command = async ({ database: { db }, env, log }) => {
  const latest = await newestRunOf(db, "reports-live", env.APP_COMMIT);
  if (!latest?.passed) {
    const why = latest
      ? `failed the last time (run ${latest.id}, started at ${latest.startedAt.toISOString()})`
      : "hasn't run for this version yet";
    throw new Error(`The site can't open: the suite reports-live ${why}. "acceptance reports-live" has to pass first`);
  }
  const row = { key: "site_open", value: true };
  await db
    .insert(settings)
    .values(row)
    .onConflictDoUpdate({ target: settings.key, set: { value: true, updatedAt: new Date() } });
  log.info({ website: env.WEB_URL }, "everybody can see the whole website within a minute");
  return { passed: true, summary: { open: true, because: latest.id } };
};
