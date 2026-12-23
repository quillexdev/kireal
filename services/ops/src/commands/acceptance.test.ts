import type { Log } from "@kireal/service-shared/log";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Suite } from "../acceptance/suite.ts";
import type { OpsContext } from "../context.ts";
import { acceptance } from "./acceptance.ts";

const { suite } = vi.hoisted(() => ({
  /** Every suite has two cases here, named after itself. */
  suite: (name: string) => async (t: Suite) => {
    await t.test(`${name}1`, "one thing", async () => "seen");
    await t.test(`${name}2`, "another thing", async () => "seen");
  },
}));
vi.mock("../acceptance/api.ts", () => ({ apiSuite: suite("api") }));
vi.mock("../acceptance/content.ts", () => ({ contentSuite: suite("content") }));
vi.mock("../acceptance/faults.ts", () => ({ faultsSuite: suite("faults") }));
vi.mock("../acceptance/launch.ts", () => ({ launchSuite: suite("all") }));
vi.mock("../acceptance/live.ts", () => ({ liveSuite: suite("reports-live") }));
vi.mock("../acceptance/locks.ts", () => ({ locksSuite: suite("locks") }));
vi.mock("../acceptance/reports.ts", () => ({ reportsSuite: suite("reports") }));
vi.mock("../acceptance/web/live.ts", () => ({ recomputeInBrowser: vi.fn() }));
vi.mock("../acceptance/web/ops.ts", () => ({ stageOf: vi.fn() }));
vi.mock("../acceptance/web/web.ts", () => ({ webSuite: suite("web") }));

const ALL = ["all", "api", "content", "faults", "locks", "reports", "reports-live", "web"];
let env: { APP_ENV: string };
let context: OpsContext;
beforeEach(() => {
  env = { APP_ENV: "staging" };
  const log = { info: vi.fn(), error: vi.fn() } as unknown as Log;
  context = { env, log, life: { signal: new AbortController().signal } } as unknown as OpsContext;
});

describe("acceptance", () => {
  it("runs whole suites, or only the cases that somebody names", async () => {
    const { passed, summary } = await acceptance(context, ["api", "web:web2"]);
    expect(passed).toBe(true);
    expect(summary).toMatchObject({ api: [{ id: "api1" }, { id: "api2" }], "web:web2": [{ id: "web2" }] });
    expect(summary["web:web2"]).toHaveLength(1);
  });

  it.each(ALL)("fails if %s doesn't have one of the named cases", async (name) => {
    const { passed, summary } = await acceptance(context, [`${name}:${name}1,z9`]);
    expect(passed).toBe(false);
    expect(summary[`${name}:${name}1,z9`]).toMatchObject([
      { id: `${name}1`, passed: true },
      { id: "z9", passed: false, detail: `The cases here are ${name}1, ${name}2` },
    ]);
  });

  it("only sends transactions outside of production", async () => {
    env.APP_ENV = "production";
    await expect(acceptance(context, ["api", "reports", "faults"])).rejects.toThrow("test wallets: reports, faults");
    expect((await acceptance(context, ["api", "content", "reports-live", "web"])).passed).toBe(true);
  });

  it("refuses a suite that doesn't exist, before it runs anything", async () => {
    for (const args of [[], ["api", "wep"], ["toString"]]) {
      await expect(acceptance(context, args)).rejects.toThrow("Usage: acceptance");
    }
    expect(context.log.info).not.toHaveBeenCalled();
  });
});
