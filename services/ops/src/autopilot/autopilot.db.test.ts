import { MAINNET, MULTICALL3, multicallAbi } from "@kireal/chain";
import { contract } from "@kireal/chain/testing";
import { launchSteps, opsRuns, settings } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import type { Address } from "@kireal/engine";
import { type Launch, launchSchema } from "@kireal/service-shared/launch";
import { eq, isNull } from "drizzle-orm";
import { getAddress, parseAbi, toHex } from "viem";
import { afterEach, beforeEach, describe, expect, inject, it, vi } from "vitest";
import type { OpsContext } from "../context.ts";
import { type TestContext, testContext } from "../jobs/testing.ts";
import { Autopilot } from "./autopilot.ts";
import { itemOf } from "./gate.ts";
import { FakeNode, type LocalServer, launchRecord, moneyOn, otherApi } from "./testing.ts";

/** The real suites need a whole deployment. */
const acceptance = vi.hoisted(() => vi.fn());
vi.mock("../commands/acceptance.ts", () => ({ acceptance }));
/** Everything is deployed. What is there otherwise needs the compiled contracts. */
vi.mock("../lib/infra-state.ts", () => ({ hasCode: async () => true, infraGas: async () => 0n }));

const [OLD, COMMIT] = ["b".repeat(40), "c".repeat(40)];
const TESTNET = ["T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8"];

let database: TestDatabase;
let node: FakeNode;
let server: LocalServer;
let other: Awaited<ReturnType<typeof otherApi>>;
let test: TestContext;
let context: OpsContext;
beforeEach(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
  node = new FakeNode();
  const nothing = { balanceOf: () => 0n };
  node.contracts.set(
    MAINNET.uniswap.weth,
    contract(parseAbi(["function balanceOf(address) view returns (uint256)"]), nothing),
  );
  // There are no locks yet.
  const zeros = (calls: readonly unknown[]) => calls.map(() => ({ success: true, returnData: toHex(0, { size: 32 }) }));
  node.contracts.set(MULTICALL3, contract(multicallAbi, { aggregate3: zeros }));
  server = await node.serve();
  other = await otherApi();
  begin("staging");
});
afterEach(async () => {
  test.close();
  await server.close();
  await other.close();
  await database.close();
});

/** A new container with the same database. */
function begin(APP_ENV: "rehearsal" | "staging" | "production"): void {
  test?.close();
  test = testContext(database, { APP_ENV, PEER_API_URL: other.url });
  const wallets = context?.wallets;
  const [math, locks, reports] = ["1", "2", "3"].map((digit) => `0x${digit.repeat(40)}`) as [Address, Address, Address];
  const money = { ...moneyOn(server.url), ...(wallets && { wallets }) };
  context = { ...test.context, ...money, contracts: { math, locks, reports } };
}
/** Asks the other environment once, and doesn't wait for it. */
const newPilot = () => new Autopilot(context, 0);
const treasury = () => getAddress(context.wallets.treasury.account.address);

const store = (id: string, state: string, commit = COMMIT, note = `${id} was here`) =>
  database.db
    .insert(launchSteps)
    .values({ id, state, detail: { commit, note }, startedAt: new Date(), finishedAt: new Date() });
const steps = async () => new Map((await database.db.select().from(launchSteps)).map((row) => [row.id, row]));
const remember = (value: Launch) => database.db.insert(settings).values({ key: "launch", value });
const remembered = async (): Promise<Launch> => {
  const [row] = await database.db.select().from(settings).where(eq(settings.key, "launch"));
  return launchSchema.parse(row?.value);
};
/** Lets the autopilot run until it has written something down for this version, and stops it. */
async function firstNews(): Promise<Launch> {
  const running = newPilot().run();
  const news = await vi.waitFor(async () => {
    const launch = await remembered();
    expect(launch.commit).toBe(COMMIT);
    return launch;
  });
  await test.stop();
  await expect(running).rejects.toThrow("SIGTERM");
  return news;
}

describe("a launch that is over", () => {
  beforeEach(async () => {
    for (const id of TESTNET) await store(id, "done", OLD);
  });

  it("stays over with a new version, also if production doesn't answer now", async () => {
    await remember(launchRecord({ commit: OLD, done: TESTNET, mainnet: "done" }));
    other.says.isAway = true;
    await newPilot().run();
    const rows = [...(await steps()).values()];
    expect(rows.map(({ state, detail }) => [state, detail])).toEqual(
      TESTNET.map((id) => ["done", { commit: OLD, note: `${id} was here` }]),
    );
    // The page still shows what production has said last, and which version the checks were about.
    expect(await remembered()).toMatchObject({ commit: OLD, gate: { passed: true }, mainnet: { state: "done" } });
  });

  it("is made again as far as it depends on the version while production isn't done", async () => {
    // What it says now counts more than what it has said before.
    await remember(launchRecord({ commit: OLD, done: TESTNET, mainnet: "done" }));
    other.says.launch = launchRecord({ commit: COMMIT, mainnet: "waiting_for_funds" });
    expect((await firstNews()).gate.passed).toBe(false);
    const rows = await steps();
    const [again, stay] = [
      ["T3", "T4", "T6", "T7", "T8"],
      ["T1", "T2", "T5"],
    ];
    expect(again.filter((id) => rows.get(id)?.state === "done")).toEqual([]);
    expect(stay.filter((id) => rows.get(id)?.state !== "done")).toEqual([]);
  });
});

it("the suites for mainnet get no test wallets, also in the rehearsal, because there they may only read", async () => {
  begin("rehearsal");
  for (const id of ["T1", "T2", "T3", "T4", "T5", "T7", "T8", "M1", "M2", "M3", "M4"]) await store(id, "done");
  node.add(treasury(), 10n ** 18n);
  const seen: string[] = [];
  /** What a process would leave behind if it ended in the middle of a suite. */
  const left: unknown[] = [];
  acceptance.mockImplementation(async ({ wallets }: OpsContext, [name = ""]: readonly string[]) => {
    seen.push(`${name}: ${wallets.tests.length}`);
    left.push(
      ...(await database.db.select().from(opsRuns).where(isNull(opsRuns.finishedAt))).map((run) => run.summary),
    );
    return { passed: true, summary: { [name]: [{ id: "X1", passed: true }] } };
  });
  await newPilot().run();
  const only = (wallets: number) => seen.filter((line) => line.endsWith(`: ${wallets}`));
  expect(only(10)).toEqual(["reports: 10", "locks: 10", "api: 10", "web: 10", "content: 10"]);
  expect(only(0)).toEqual(["api: 0", "web: 0", "content: 0"]);
  expect(seen).toHaveLength(8);
  for (const name of ["reports", "locks", "api", "web", "content"]) expect(left).toContainEqual({ args: [name] });
  expect((await remembered()).mainnet.state).toBe("done");
});

it.each(["staging", "production"] as const)(
  "a new version says nothing before it knows which checks still count, because %s's word is trusted",
  async (env) => {
    const before = launchRecord({ commit: OLD, done: TESTNET, passed: true });
    await remember(before);
    for (const id of env === "staging" ? TESTNET : ["M1"]) await store(id, "done", OLD);
    begin(env);
    other.says.isAway = true;
    const hasAsked = (times: number) =>
      vi.waitFor(() => {
        const lines = test.lines.filter((line) => line.includes("couldn't ask the other environment"));
        expect(lines).toHaveLength(times);
      });
    const pilot = new Autopilot(context);
    // It waits two minutes for the first answer. Meanwhile, the other part of it goes on asking.
    const running = pilot.run();
    await hasAsked(1);
    const asking = pilot.exchange();
    await hasAsked(2);
    await new Promise((done) => setTimeout(done, 200));
    expect(await remembered()).toEqual(before);
    await test.stop();
    await expect(running).rejects.toThrow("SIGTERM");
    await asking;
  },
);

it("a new version still knows where the contracts were created, because later no node may know it", async () => {
  const tx = toHex(7, { size: 32 });
  const contracts = [{ name: "KirealMath", address: `0x${"1".repeat(40)}`, tx, block: 500 }];
  other.says.launch = launchRecord({ commit: COMMIT });
  for (const [APP_ENV, id] of [
    ["staging", "T2"],
    ["production", "M3"],
  ] as const) {
    begin(APP_ENV);
    const detail = { commit: OLD, note: "It failed", failures: 4, contracts, tx };
    await database.db.insert(launchSteps).values({ id, state: "waiting", attempt: 2, detail });
    await firstNews();
    const kept = { contracts, tx, commit: COMMIT, treasury: treasury().toLowerCase() };
    expect((await steps()).get(id)).toMatchObject({ state: "pending", attempt: 0 });
    expect((await steps()).get(id)?.detail).toEqual(kept);
    await database.db.delete(settings);
  }
});

it("begins again with a new Treasury, asks for its funds, and says nothing about the old contracts", async () => {
  other.says.launch = launchRecord({ commit: COMMIT, done: TESTNET, passed: true });
  const contracts = [{ name: "KirealMath", address: `0x${"1".repeat(40)}`, tx: toHex(7, { size: 32 }), block: 500 }];
  const old = { commit: COMMIT, treasury: `0x${"9".repeat(40)}`, contracts, tx: contracts[0]?.tx, note: "Done" };
  for (const [APP_ENV, ids] of [
    ["staging", ["T1", "T2", "T3", "T5"]],
    ["production", ["M1", "M2", "M3"]],
  ] as const) {
    begin(APP_ENV);
    for (const id of ids) await database.db.insert(launchSteps).values({ id, state: "done", detail: old });
    const news = await firstNews();
    for (const id of ids) {
      const step = (await steps()).get(id);
      expect(step?.detail, id).toMatchObject({ treasury: treasury().toLowerCase() });
      expect(step?.detail, id).not.toHaveProperty("contracts");
      // Only the first one can already be done again, because it needs no funds.
      if (id !== "M1") expect(step?.state, id).not.toBe("done");
    }
    expect(news[APP_ENV === "staging" ? "testnet" : "mainnet"].steps.map(({ tx }) => tx).filter(Boolean)).toEqual([]);
    if (APP_ENV === "staging") expect(news.testnet).toMatchObject({ state: "waiting_for_funds", address: treasury() });
    await database.pool.query("truncate launch_steps, settings");
  }
});

describe("the launch page", () => {
  it.each(["staging", "rehearsal"] as const)(
    "never gets an amount before the network has said one (%s)",
    async (env) => {
      await remember(launchRecord({ commit: OLD }));
      begin(env);
      node.isAway = true;
      const unknown = { state: "waiting_for_funds", address: treasury(), requiredWei: null, balanceWei: "2" };
      expect((await firstNews()).testnet).toMatchObject(unknown);

      await database.db.delete(settings);
      begin(env);
      node.isAway = false;
      const needed = 3n * (350_000_000n * node.gasPrice + 4n * 10n ** 15n);
      const known = { address: treasury(), requiredWei: String(needed), balanceWei: "0" };
      expect((await firstNews()).testnet).toMatchObject(known);
    },
  );

  it("names mainnet's address without an amount until production's node has said one", async () => {
    begin("production");
    other.says.launch = launchRecord({ commit: COMMIT, done: TESTNET, passed: true });
    await store("M1", "done");
    node.isAway = true;
    const { mainnet } = await firstNews();
    expect(mainnet).toMatchObject({ state: "waiting_for_funds", address: treasury(), requiredWei: null });

    await database.db.delete(settings);
    begin("production");
    node.isAway = false;
    const needed = 3n * 1_200_000n * node.gasPrice + 10n ** 14n;
    expect((await firstNews()).mainnet).toMatchObject({ address: treasury(), requiredWei: String(needed) });
  });
});

describe("what the checks for mainnet can use", () => {
  const seen = async () => {
    const pilot = newPilot();
    await pilot.load();
    return pilot.seen();
  };

  it("is what production says now, and never what it has said to an earlier process", async () => {
    const items = [itemOf("live", true, "They passed"), itemOf("nodes", true, "They agree")];
    await remember(launchRecord({ commit: COMMIT, items }));
    other.says.isAway = true;
    expect((await seen()).production).toBeNull();
    Object.assign(other.says, { isAway: false, launch: launchRecord({ commit: COMMIT, items }) });
    expect((await seen()).production).toEqual({ commit: COMMIT, items });
  });

  it("are the suites, and sources that aren't confirmed yet only get a remark", async () => {
    await store("T5", "waiting");
    await store("T6", "running");
    expect((await seen()).testnet).toBeNull();
    await database.db.update(launchSteps).set({ state: "done" }).where(eq(launchSteps.id, "T6"));
    expect((await seen()).testnet).toBe("T6 was here. The sources aren't confirmed yet");
    await database.db.update(launchSteps).set({ state: "done" }).where(eq(launchSteps.id, "T5"));
    expect((await seen()).testnet).toBe("T6 was here");
  });

  it("is nothing that an older version has done", async () => {
    for (const id of ["T5", "T6", "T7"]) await store(id, "done", OLD);
    expect(await seen()).toMatchObject({ testnet: null, watch: null });
    await database.db.delete(launchSteps);
    for (const id of ["T5", "T6", "T7"]) await store(id, "done");
    expect(await seen()).toMatchObject({ testnet: "T6 was here", watch: "T7 was here" });
  });
});
