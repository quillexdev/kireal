import { apiSuite } from "../acceptance/api.ts";
import { contentSuite } from "../acceptance/content.ts";
import { faultsSuite } from "../acceptance/faults.ts";
import { launchSuite } from "../acceptance/launch.ts";
import { liveSuite } from "../acceptance/live.ts";
import { locksSuite } from "../acceptance/locks.ts";
import { reportsSuite } from "../acceptance/reports.ts";
import { Suite } from "../acceptance/suite.ts";
import { recomputeInBrowser } from "../acceptance/web/live.ts";
import { stageOf } from "../acceptance/web/ops.ts";
import { webSuite } from "../acceptance/web/web.ts";
import type { Command, OpsContext } from "../context.ts";

/** The suites of docs/12 that run against a deployed environment. */
const SUITES: Readonly<Record<string, (suite: Suite, context: OpsContext) => Promise<void>>> = {
  /** The launch from nothing to open locks. On the way, the autopilot runs all the others but `faults`. */
  all: launchSuite,
  api: apiSuite,
  content: (suite, context) => contentSuite(suite, stageOf(context)),
  faults: faultsSuite,
  locks: locksSuite,
  reports: reportsSuite,
  "reports-live": (suite, context) => liveSuite(suite, context, (hashes) => recomputeInBrowser(context, hashes)),
  web: (suite, context) => webSuite(suite, stageOf(context)),
};
/** Without test wallets, these leave out what needs one. So they may run in production too. */
const READING = ["api", "content", "reports-live", "web"];

/**
 * acceptance <suite[:case,case]...>: runs suites one after another. All of them run, even if one fails. The names of
 * cases are for looking into a problem: the result then says that only these ran, and a name that no case has fails it.
 */
export const acceptance: Command = async (context, args) => {
  const wanted = args.map((arg) => {
    const [name = "", cases] = arg.split(":");
    return { name, only: cases ? new Set(cases.split(",")) : null };
  });
  const names = wanted.map(({ name }) => name);
  if (names.length === 0 || names.some((name) => !Object.hasOwn(SUITES, name))) {
    throw new Error(`Usage: acceptance <suite[:case,case]...>. Suites: ${Object.keys(SUITES).join(", ")}`);
  }
  const sending = names.filter((name) => !READING.includes(name));
  if (context.env.APP_ENV === "production" && sending.length > 0) {
    throw new Error(`These suites send transactions with test wallets: ${sending.join(", ")}`);
  }
  const suites: Suite[] = [];
  for (const { name, only } of wanted) {
    const suite = new Suite(only ? `${name}:${[...only].join()}` : name, context.log, context.life.signal, only);
    suites.push(suite);
    await SUITES[name]?.(suite, context);
    suite.finish();
  }
  return {
    passed: suites.every((suite) => suite.passed),
    summary: Object.fromEntries(suites.map((suite) => [suite.name, suite.results])),
  };
};
