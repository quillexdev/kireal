import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launchSteps, opsRuns, settings } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import type { Address } from "@kireal/engine";
import { eq } from "drizzle-orm";
import { toHex } from "viem";
import { afterEach, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { type Attempt, Machine, type MachineTools } from "../autopilot/steps.ts";
import { FakeNode, type LocalServer, moneyOn } from "../autopilot/testing.ts";
import type { OpsContext } from "../context.ts";
import { type TestContext, testContext } from "../jobs/testing.ts";
import type { Wallet } from "../lib/wallets.ts";
import { estimateFunding, launchReset, openSite, status } from "./launch.ts";

const COMMIT = "c".repeat(40);
const TREASURY = `0x${"7".repeat(40)}` as Address;
const tx = (n: number) => `0x${String(n).repeat(64)}`;
const CONTRACTS = ["KirealMath", "KirealLocks", "KirealReports"].map((name, i) => ({
  name,
  address: `0x${String(i + 1).repeat(40)}`,
  tx: tx(i + 1),
  block: 100 + i,
}));

let database: TestDatabase;
let test: TestContext;
let printed: string[];
beforeEach(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
  test = testContext(database);
  printed = [];
  vi.spyOn(console, "log").mockImplementation((text: string) => void printed.push(text));
});
afterEach(async () => {
  vi.restoreAllMocks();
  test.close();
  await database.close();
});

const store = (id: string, state: string, detail: Record<string, unknown> = {}, attempt = 0) =>
  database.db.insert(launchSteps).values({ id, state, attempt, detail, startedAt: new Date(), finishedAt: null });
const stored = async (id: string) => (await database.db.select().from(launchSteps).where(eq(launchSteps.id, id)))[0];

describe("status", () => {
  const files = () => printed.filter((text) => text.startsWith("deployments/"));

  it("says in one line how far a step is, and how those go on that need an agent", async () => {
    await store("T1", "done", { note: "The funds are there" });
    await store("T2", "running");
    await status(test.context, []);
    expect(printed).toEqual(["T1 done        The funds are there", "T2 running"]);
    await store("T5", "needs_agent", { note: "The explorer doesn't answer" }, 3);
    await store("T6", "needs_agent", { note: "reports: R4" }, 3);
    await status(test.context, []);
    expect(printed.slice(4)).toEqual([
      "T5 needs_agent The explorer doesn't answer",
      "T6 needs_agent reports: R4",
      "Once that's solved: launch-reset T5, launch-reset T6",
    ]);
  });

  it("prints the file about the contracts for the repository, once a step has deployed them", async () => {
    await store("T1", "done", { note: null });
    await status(test.context, []);
    expect(files()).toEqual([]);
    await store("T2", "done", { contracts: CONTRACTS, tx: tx(3), note: "KirealMath, KirealLocks and KirealReports" });
    const { passed, summary } = await status(test.context, []);
    const [text = ""] = files();
    const [name, ...file] = text.split("\n");
    const { chainId } = test.context.chain;
    expect(name).toBe(`deployments/${chainId}.json`);
    expect(JSON.parse(file.join("\n"))).toEqual({ chainId, contracts: CONTRACTS });
    expect({ passed, steps: summary.steps }).toMatchObject({ passed: true, steps: [{ id: "T1" }, { id: "T2" }] });
  });

  it("doesn't print it in the rehearsal, whose chain has the number of the test network", async () => {
    test.close();
    test = testContext(database, { APP_ENV: "rehearsal" });
    await store("T2", "done", { contracts: CONTRACTS });
    await status(test.context, []);
    expect(files()).toEqual([]);
  });

  it("says what the website shows and offers, and the long record of the launch comes after that", async () => {
    const shown = { site_open: true, locks_open: false, new_locks_paused: true, notice: "We repair something" };
    const [launch, others] = [{ mainnet: "a long story" }, { gate_evidence: { items: {} } }];
    const rows = Object.entries({ launch, ...others, ...shown }).map(([key, value]) => ({ key, value }));
    await database.db.insert(settings).values(rows);
    const { summary } = await status(test.context, []);
    expect(summary).toEqual({ ...shown, launch, steps: [] });
    expect(Object.keys(summary)).toEqual([...Object.keys(shown), "launch", "steps"]);
  });
});

describe("launch-reset", () => {
  /** The next process of the autopilot, which has the step with these attempts and does this. */
  async function nextProcess(id: string, run: (attempt: Attempt) => Promise<void>): Promise<void> {
    const { alarms, life, log } = test.context;
    const [treasury, changed] = [TREASURY, async () => {}];
    const tools: MachineTools = { db: database.db, log, life, commit: COMMIT, treasury, alarms, changed };
    const step = { id, attempts: 3, everyCommit: true, run };
    const machine = new Machine([step], { ...tools, pollMs: 10, pauseMs: 1 });
    await machine.load();
    await machine.renew();
    await machine.finish(id);
  }

  it("gives a step all of its attempts again, and nothing that it had reached before", async () => {
    await store("T6", "needs_agent", { suites: ["reports", "locks"], note: "It failed", commit: COMMIT }, 3);
    expect(await launchReset(test.context, ["T6"])).toEqual({ passed: true, summary: { reset: "T6", kept: [] } });
    expect(await stored("T6")).toMatchObject({ state: "pending", attempt: 0, detail: {}, startedAt: null });
    const seen: unknown[] = [];
    await nextProcess("T6", async ({ detail }) => {
      seen.push(detail.suites);
      if (seen.length < 3) throw new Error("The network is slow");
    });
    expect(seen).toEqual([undefined, undefined, undefined]);
    expect(await stored("T6")).toMatchObject({ state: "done", attempt: 2 });
  });

  it("keeps what says how the contracts were deployed, because that happens only once", async () => {
    // Whoever makes a new Treasury may reset the step before that, and then the contracts are somebody else's.
    const deployed = { contracts: CONTRACTS, tx: tx(3), treasury: TREASURY };
    await store("T2", "needs_agent", { ...deployed, note: "No answer", commit: COMMIT }, 3);
    const { summary } = await launchReset(test.context, ["T2"]);
    expect(summary).toEqual({ reset: "T2", kept: ["contracts", "tx", "treasury"] });
    expect((await stored("T2"))?.detail).toEqual(deployed);
  });

  it("only touches a step that needs an agent, and names those that do", async () => {
    await store("T5", "done", { note: "Published" }, 1);
    await store("T6", "running", { suites: ["reports"] }, 1);
    const before = await database.db.select().from(launchSteps);
    for (const args of [["T5"], ["T6"], ["T9"], []]) {
      await expect(launchReset(test.context, args)).rejects.toThrow("No step needs an agent");
    }
    expect(await database.db.select().from(launchSteps)).toEqual(before);
    await store("T7", "needs_agent");
    await store("M1", "needs_agent");
    await expect(launchReset(test.context, ["t7"])).rejects.toThrow("These need an agent: M1, T7");
  });
});

describe("estimate-funding", () => {
  let node: FakeNode;
  let server: LocalServer;
  beforeEach(async () => {
    node = new FakeNode();
    server = await node.serve();
  });
  afterEach(() => server.close());

  /** Production before any of the three contracts exists. */
  function production(): OpsContext {
    for (const { name } of CONTRACTS) {
      const code = { object: "0x6001" };
      mkdirSync(join(test.folder, "out", `${name}.sol`), { recursive: true });
      const artifact = JSON.stringify({ abi: [], bytecode: code, deployedBytecode: code });
      writeFileSync(join(test.folder, "out", `${name}.sol`, `${name}.json`), artifact);
    }
    const [math, locks, reports] = CONTRACTS.map(({ address }) => address);
    const env = { ...test.context.env, APP_ENV: "production", CONTRACTS_DIR: test.folder };
    const money = moneyOn(server.url);
    node.contracts.set(money.chain.uniswap.weth, () => toHex(0n, { size: 32 }));
    return { ...test.context, ...money, env, contracts: { math, locks, reports } } as unknown as OpsContext;
  }

  it("counts what the canary already has, so that nobody is asked for it twice", async () => {
    const context = production();
    const { canary, treasury } = context.wallets;
    const [half, address] = [10n ** 14n, treasury.account.address];
    node.add(address, half);
    expect((await estimateFunding(context, [])).summary).toMatchObject({ address, balance: half, areEnough: false });
    node.add((canary as Wallet).account.address, half);
    const { passed, summary } = await estimateFunding(context, []);
    expect({ passed, ...summary }).toMatchObject({ passed: true, balance: 2n * half, areEnough: true });
  });

  it("names no amount if the network doesn't say what everything costs", async () => {
    const context = production();
    node.isAway = true;
    await expect(estimateFunding(context, [])).rejects.toThrow("hasn't said yet what everything costs");
  });
});

describe("open-site", () => {
  const at = (minute: number) => new Date(Date.UTC(2027, 0, 10, 12, minute));
  /** Stores a run of the suite with real tokens that began in this minute. */
  const ran = (minute: number, passed: boolean, commit = COMMIT) => {
    const time = { startedAt: at(minute), finishedAt: at(minute + 1) };
    return database.db.insert(opsRuns).values({
      ...{ command: "acceptance", commit, passed, summary: { "reports-live": [] } },
      ...time,
    });
  };
  const isOpen = async () =>
    (await database.db.select().from(settings).where(eq(settings.key, "site_open")))[0]?.value ?? null;

  it("needs the suite with real tokens for this version", async () => {
    await expect(openSite(test.context, [])).rejects.toThrow("hasn't run for this version yet");
    await ran(10, true, "b".repeat(40));
    await expect(openSite(test.context, [])).rejects.toThrow("hasn't run for this version yet");
    expect(await isOpen()).toBeNull();
    await ran(20, true);
    expect(await openSite(test.context, [])).toEqual({ passed: true, summary: { open: true, because: 2 } });
    expect(await isOpen()).toBe(true);
  });

  it("doesn't count an older run that passed when the newest one failed", async () => {
    await ran(10, true);
    await ran(20, false);
    await expect(openSite(test.context, [])).rejects.toThrow("run 2, started at 2027-01-10T12:20:00.000Z");
    expect(await isOpen()).toBeNull();
    await ran(30, true);
    await openSite(test.context, []);
    expect(await isOpen()).toBe(true);
  });
});
