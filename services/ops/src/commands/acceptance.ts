import { apiSuite } from "../acceptance/api.ts";
import { locksSuite } from "../acceptance/locks.ts";
import { reportsSuite } from "../acceptance/reports.ts";
import { Suite } from "../acceptance/suite.ts";
import type { Command, OpsContext } from "../context.ts";

/** The suites of docs/12 that run against a deployed environment. */
const SUITES: Readonly<Record<string, (suite: Suite, context: OpsContext) => Promise<void>>> = {
  api: apiSuite,
  locks: locksSuite,
  reports: reportsSuite,
};
/** These only read in production, so they may run there too. */
const READING = ["api"];

/** acceptance <suite...>: runs suites one after another. All of them run, even if one fails. */
export const acceptance: Command = async (context, names) => {
  const unknown = names.filter((name) => !(name in SUITES));
  if (names.length === 0 || unknown.length > 0) {
    throw new Error(`Usage: acceptance <suite...>. Suites: ${Object.keys(SUITES).join(", ")}`);
  }
  const sending = names.filter((name) => !READING.includes(name));
  if (context.env.APP_ENV === "production" && sending.length > 0) {
    throw new Error(`These suites send transactions with test wallets: ${sending.join(", ")}`);
  }
  const suites: Suite[] = [];
  for (const name of names) {
    const suite = new Suite(name, context.log, context.life.signal);
    suites.push(suite);
    await SUITES[name]?.(suite, context);
  }
  return {
    passed: suites.every((suite) => suite.passed),
    summary: Object.fromEntries(suites.map((suite) => [suite.name, suite.results])),
  };
};
