import { opsRuns } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import type { Address } from "@kireal/engine";
import { toHex } from "viem";
import { afterEach, beforeEach, describe, expect, inject, it, vi } from "vitest";
import type { OpsContext } from "../context.ts";
import { type TestContext, testContext } from "../jobs/testing.ts";
import type { Funds } from "./funds.ts";
import { type GateItem, itemOf } from "./gate.ts";
import { mainnetSteps } from "./mainnet.ts";
import { GateError } from "./peer.ts";
import type { Attempt, Detail } from "./steps.ts";
import { attemptWith, FakeNode, type LocalServer, launchRecord, moneyOn, otherApi } from "./testing.ts";
import type { StepTools } from "./testnet.ts";

const COMMIT = "c".repeat(40);
const [math, locks, reports] = ["1", "2", "3"].map((digit) => `0x${digit.repeat(40)}`) as [Address, Address, Address];

/** The real command needs Foundry and the compiled contracts. */
const contractsDeploy = vi.hoisted(() => vi.fn());
vi.mock("../commands/contracts-deploy.ts", () => ({ contractsDeploy }));
/** The real places are on the internet. */
const publishSources = vi.hoisted(() => vi.fn());
vi.mock("../lib/sources.ts", async (importOriginal) => ({ ...(await importOriginal<object>()), publishSources }));

let database: TestDatabase;
let test: TestContext;
let context: OpsContext;
let [one, two]: [FakeNode, FakeNode] = [new FakeNode(), new FakeNode()];
let other: Awaited<ReturnType<typeof otherApi>>;
let servers: LocalServer[];
/** What each run of the suite with real tokens finds: the cases that fail. */
let results: (() => readonly string[])[];
beforeEach(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
  [one, two] = [new FakeNode(), new FakeNode()];
  other = await otherApi();
  servers = [await one.serve(), await two.serve(), other];
  const [a, b] = servers.map(({ url }) => url) as [string, string];
  const nodes = { RPC_URLS_A: [a], RPC_URLS_B: [b.replace("127.0.0.1", "localhost")] };
  test = testContext(database, { APP_ENV: "production", PEER_API_URL: other.url, ...nodes });
  context = { ...test.context, ...moneyOn(a), contracts: { math, locks, reports } };
  results = [];
  contractsDeploy.mockReset().mockResolvedValue({ passed: true, summary: {} });
});
afterEach(async () => {
  test.close();
  for (const server of servers) await server.close();
  await database.close();
});

/** Stores a run of the suite, as every command does it. */
const ran = (passed: boolean) =>
  database.db
    .insert(opsRuns)
    .values({ command: "acceptance", commit: COMMIT, passed, summary: { "reports-live": [] }, finishedAt: new Date() });
function run(id: string, attempt: Attempt, tools: Partial<StepTools> = {}): Promise<void> {
  const runSuite = async (name: string) => {
    const failed = results.shift()?.();
    if (name !== "reports-live" || !failed) throw new Error(`Nobody has asked for ${name} now`);
    await ran(failed.length === 0);
    return failed;
  };
  const step = mainnetSteps(context, { runSuite, ...tools } as StepTools).find((step) => step.id === id);
  if (!step) throw new Error(`There is no step ${id}`);
  return step.run(attempt);
}
const tested = { commit: COMMIT, done: ["T6"] };
const itemsIn = (detail: Detail) =>
  (detail.items as readonly GateItem[]).map(({ id, passed, detail }) => ({ id, passed, detail }));
const NODE_AWAY = "The two nodes: localhost doesn't answer";
const NOT_PASSED = "The checks on the test network haven't all passed";
const OTHER_VERSION = "The test network's checks are about another version";
const AGREE = { id: "nodes", passed: true, detail: "0.1 and localhost agree on block 700" };

describe("the wait for every check", () => {
  it("takes as long as a node or the test network's autopilot is away, and uses up no attempt", async () => {
    [other.says.isAway, two.isAway] = [true, true];
    results = [() => []];
    const { attempt, waits, note } = attemptWith(
      {},
      {
        onWait(times) {
          if (times === 4) Object.assign(other.says, { isAway: false, launch: launchRecord(tested) });
          if (times === 5) two.isAway = false;
          // No reports without both nodes, and none before the suites have passed there.
          expect(results).toHaveLength(times < 6 ? 1 : 0);
          if (times === 6) other.says.launch = launchRecord({ ...tested, passed: true });
        },
      },
    );
    await run("M1", attempt);
    const nobody = `${NODE_AWAY}. The test network's autopilot doesn't answer`;
    const notes = [nobody, nobody, nobody, nobody, `${NODE_AWAY}. ${NOT_PASSED}`, NOT_PASSED];
    expect(waits).toEqual(notes.map((note) => ({ note, minutes: 1 })));
    expect(note()).toBe("Every check has passed for this version");
    const live = { id: "live", passed: true, detail: "They passed again with other tokens" };
    expect(itemsIn(attempt.detail)).toEqual([AGREE, live]);
  });

  it("begins again with the reports if a node went away while they were made", async () => {
    other.says.launch = launchRecord({ ...tested, passed: true });
    const interrupted = () => {
      two.isAway = true;
      return ["V1", "V2"];
    };
    results = [interrupted, interrupted, interrupted, interrupted, () => []];
    const back = () => {
      two.isAway = false;
    };
    const { attempt, waits } = attemptWith({}, { onWait: back });
    await run("M1", attempt);
    expect(waits.map(({ note }) => note)).toEqual([
      `${NODE_AWAY}. The reports about real tokens haven't passed yet`,
      `${NODE_AWAY}. The reports about real tokens haven't passed yet`,
      `${NODE_AWAY}. The reports about real tokens haven't passed yet`,
      `${NODE_AWAY}. The reports about real tokens haven't passed yet`,
    ]);
    expect(results).toEqual([]);
  });

  it("fails if reports are wrong while both nodes are there", async () => {
    other.says.launch = launchRecord(tested);
    results = [() => ["V2", "V3"]];
    const { attempt, waits } = attemptWith();
    await expect(run("M1", attempt)).rejects.toThrow("Reports about real tokens: V2, V3 failed");
    expect([waits, itemsIn(attempt.detail)]).toEqual([[], [AGREE]]);
  });

  it("only ends with what the test network says after the reports, because they take minutes", async () => {
    other.says.launch = launchRecord({ ...tested, passed: true });
    const meanwhile = () => {
      other.says.launch = launchRecord({ commit: "d".repeat(40), done: ["T6"], passed: true });
      return [];
    };
    results = [meanwhile];
    const back = () => {
      other.says.launch = launchRecord({ ...tested, passed: true });
    };
    const { attempt, waits } = attemptWith({}, { onWait: back });
    await run("M1", attempt);
    expect(waits).toEqual([{ note: OTHER_VERSION, minutes: 1 }]);
  });

  it("goes on when the database is back, with what the test network says then", async () => {
    other.says.launch = launchRecord({ ...tested, passed: true });
    await ran(true);
    await database.pool.query("alter table ops_runs rename to gone");
    const items = [itemOf("nodes", true, "They agreed"), itemOf("live", true, "They passed")];
    const { attempt, waits } = attemptWith(
      { items },
      {
        async onWait(times) {
          if (times === 1) other.says.launch = launchRecord({ ...tested, commit: "d".repeat(40), passed: true });
          if (times === 2) await database.pool.query("alter table gone rename to ops_runs");
          if (times === 3) other.says.launch = launchRecord({ ...tested, passed: true });
        },
      },
    );
    await run("M1", attempt);
    const nobody = "The database doesn't answer";
    expect(waits.map(({ note }) => note)).toEqual([nobody, nobody, OTHER_VERSION]);
  });

  it("takes back what an older run has proved once a newer one failed", async () => {
    other.says.launch = launchRecord({ ...tested, passed: true });
    await ran(true);
    await ran(false);
    results = [() => []];
    const seen: (boolean | undefined)[] = [];
    const items = [itemOf("nodes", true, "They agreed"), itemOf("live", true, "They passed")];
    const { attempt } = attemptWith(
      { items },
      {
        onKeep: (detail) => {
          seen.push(itemsIn(detail).find(({ id }) => id === "live")?.passed);
        },
      },
    );
    await run("M1", attempt);
    expect([seen[0], seen.at(-1), results]).toEqual([false, true, []]);
  });
});

describe("the contracts on mainnet", () => {
  it("only go there once every check has passed, and a check that can't be made is no failure", async () => {
    const news: (() => unknown)[] = [
      () => Object.assign(other.says, { launch: launchRecord({ commit: "d".repeat(40), passed: true }) }),
      () => Object.assign(other.says, { launch: launchRecord(tested) }),
      () => Object.assign(other.says, { launch: launchRecord({ ...tested, passed: true }) }),
      () => ran(true),
      // The same is checked again right before something is sent.
      () => {},
    ];
    other.says.isAway = true;
    contractsDeploy.mockRejectedValueOnce(new GateError(NOT_PASSED));
    const { attempt, waits, note } = attemptWith(
      {},
      {
        async onWait(times) {
          expect(contractsDeploy).toHaveBeenCalledTimes(times <= 4 ? 0 : 1);
          other.says.isAway = false;
          await news[times - 1]?.();
        },
      },
    );
    await run("M3", attempt);
    expect(waits).toEqual(
      [
        "The test network's autopilot doesn't answer",
        OTHER_VERSION,
        NOT_PASSED,
        "The newest reports about real tokens haven't passed for this version",
        NOT_PASSED,
      ].map((note) => ({ note, minutes: 1 })),
    );
    expect(contractsDeploy).toHaveBeenCalledTimes(2);
    expect(note()).toBe("A private network has no block explorer");
  });

  it("are a failure if they aren't what was tested, or if something else goes wrong", async () => {
    other.says.launch = launchRecord({ ...tested, passed: true });
    await ran(true);
    contractsDeploy.mockResolvedValueOnce({ passed: false, summary: {} });
    await expect(run("M3", attemptWith().attempt)).rejects.toThrow("aren't the ones that were tested");
    contractsDeploy.mockRejectedValueOnce(new Error("forge script failed"));
    await expect(run("M3", attemptWith().attempt)).rejects.toThrow("forge script failed");
  });

  it("are written down with their transactions and blocks", async () => {
    other.says.launch = launchRecord({ ...tested, passed: true });
    await ran(true);
    const from = context.wallets.treasury.account.address.toLowerCase() as Address;
    const txs = [0xa0, 0xa1, 0xa2].map((n) => toHex(n, { size: 32 }));
    for (const [nonce, hash] of txs.entries()) one.mined.push({ hash, from, nonce, block: 500n + BigInt(nonce) });
    const { attempt } = attemptWith();
    await run("M3", attempt);
    expect(attempt.detail).toMatchObject({
      contracts: [
        { name: "KirealMath", address: math, tx: txs[0], block: 500 },
        { name: "KirealLocks", address: locks, tx: txs[1], block: 501 },
        { name: "KirealReports", address: reports, tx: txs[2], block: 502 },
      ],
      tx: txs[2],
    });
  });

  it("don't open for anybody if their sources aren't confirmed after a day", async () => {
    context = { ...context, env: { ...context.env, EXPLORER_URL: "https://explorer.example" } };
    other.says.launch = launchRecord({ ...tested, passed: true });
    await ran(true);
    publishSources.mockRejectedValue(new Error("Sourcify answered 503"));
    const { attempt, waits } = attemptWith({}, { onWait: (times) => expect(times).toBeLessThan(10) });
    const reason = "The sources aren't confirmed yet. Sourcify answered 503";
    await expect(run("M3", attempt)).rejects.toThrow(reason);
    expect(waits.map(({ note }) => note)).toEqual(Array(9).fill(reason));
  });
});

it("the canary only begins if the funds pay for twice what it costs", async () => {
  const funds = { refresh: async () => {}, isKnown: true, areEnough: false, areShort: false } as Funds;
  const askForFunds = async () => {
    throw new Error("The owner is asked first");
  };
  await expect(run("M4", attemptWith().attempt, { funds, askForFunds })).rejects.toThrow("The owner is asked first");
});
