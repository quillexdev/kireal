import type { Address } from "@kireal/engine";
import { toHex } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpsContext } from "../context.ts";
import { costOf, topUpAll } from "../lib/funding.ts";
import type { Wallet } from "../lib/wallets.ts";
import { type Funds, testnetCost, testnetFunds } from "./funds.ts";
import { attemptWith, FakeNode, type LocalServer, moneyOn, warnings } from "./testing.ts";
import { testnetSteps } from "./testnet.ts";

/** Gas for what isn't deployed yet. The real estimates need the compiled contracts. */
const missing = vi.hoisted(() => ({ gas: 0n }));
vi.mock("../lib/infra-state.ts", () => ({ hasCode: async () => true, infraGas: async () => missing.gas }));
/** The real command needs Foundry. */
vi.mock("../commands/contracts-deploy.ts", () => ({ contractsDeploy: async () => ({ passed: true, summary: {} }) }));
/** The real places are on the internet. */
const publishSources = vi.hoisted(() => vi.fn());
vi.mock("../lib/sources.ts", async (importOriginal) => ({ ...(await importOriginal<object>()), publishSources }));

const [math, locks, reports] = ["1", "2", "3"].map((digit) => `0x${digit.repeat(40)}`) as [Address, Address, Address];

let node: FakeNode;
let server: LocalServer;
let context: OpsContext;
let lines: string[];
beforeEach(async () => {
  node = new FakeNode();
  server = await node.serve();
  setUp();
});
afterEach(() => server.close());

/** A launch with an empty wallet that has sent its first three transactions. */
function setUp(): void {
  const { log, lines: written } = warnings();
  lines = written;
  const rest = { contracts: { math, locks, reports }, env: { APP_ENV: "staging" } };
  const life = { signal: new AbortController().signal };
  context = { ...moneyOn(server.url), ...rest, life, log } as unknown as OpsContext;
  const from = context.wallets.treasury.account.address.toLowerCase() as Address;
  for (const nonce of [0, 1, 2]) {
    node.mined.push({ hash: toHex(0xa0 + nonce, { size: 32 }), from, nonce, block: 900n + BigInt(nonce) });
  }
}
function runStep(id: string, attempt: ReturnType<typeof attemptWith>["attempt"], tools: object = {}): Promise<void> {
  const step = testnetSteps(context, tools as Parameters<typeof testnetSteps>[1]).find((step) => step.id === id);
  if (!step) throw new Error(`There is no step ${id}`);
  return step.run(attempt);
}

it("the deployment is written down with the address, the transaction and the block of each contract", async () => {
  const { attempt } = attemptWith();
  await runStep("T2", attempt);
  expect(attempt.detail).toEqual({
    contracts: [
      { name: "KirealMath", address: math, tx: toHex(0xa0, { size: 32 }), block: 900 },
      { name: "KirealLocks", address: locks, tx: toHex(0xa1, { size: 32 }), block: 901 },
      { name: "KirealReports", address: reports, tx: toHex(0xa2, { size: 32 }), block: 902 },
    ],
    tx: toHex(0xa2, { size: 32 }),
    note: "KirealMath, KirealLocks and KirealReports",
  });
});

it("the sources are sent for as long as that takes, and nobody has to do anything about it", async () => {
  context = { ...context, env: { ...context.env, EXPLORER_URL: "https://explorer.example" } };
  publishSources.mockRejectedValue(new Error("Sourcify answered 503"));
  const comeBack = (times: number) => {
    if (times === 100) publishSources.mockResolvedValue([{ sourcify: true, explorer: true }]);
  };
  const { attempt, waits, note } = attemptWith({}, { onWait: comeBack });
  await runStep("T5", attempt);
  expect(waits).toHaveLength(100);
  expect(waits.at(-1)?.note).toBe("The sources aren't confirmed yet. Sourcify answered 503");
  expect(note()).toBe("The block explorer and Sourcify show the source of all three contracts");
});

/** Gas for the three contracts, and for the copies of Uniswap's. */
const [CONTRACTS, INFRA] = [5_000_000n, 33_000_000n];
/**
 * For each wallet of a suite: the gas and the wei that it gets, and what is gone afterwards. Some wei stay in pools. No
 * suite may set aside more than this, and together they use what the launch page counts for them.
 */
const NEEDS: Readonly<Record<string, { wallets: number; gas: bigint; wei: bigint; used: bigint; gone: bigint }>> = {
  reports: { wallets: 10, gas: 50_000_000n, wei: 51n * 10n ** 13n, used: 25_000_000n, gone: 34n * 10n ** 13n },
  locks: { wallets: 1, gas: 192_000_000n, wei: 2n * 10n ** 13n, used: 60_000_000n, gone: 2n * 10n ** 13n },
  web: { wallets: 10, gas: 30_000_000n, wei: 10n * 10n ** 13n, used: 4_000_000n, gone: 5n * 10n ** 13n },
};

describe("the owner's funds", () => {
  const add = (wallet: Wallet, value: bigint) => node.add(wallet.account.address, value);
  const ran: string[] = [];
  /** Does with the funds what a suite does. */
  async function runSuite(name: string): Promise<readonly string[]> {
    const { wallets = 0, gas = 0n, wei = 0n, used = 0n, gone = 0n } = NEEDS[name] ?? {};
    const own = context.wallets.tests.slice(0, wallets);
    await topUpAll(context, own, gas * node.gasPrice + wei);
    for (const wallet of own) add(wallet, -used * node.gasPrice - gone);
    ran.push(name);
    return [];
  }

  it("count as much for the suites as the ones here use, so that both numbers change together", async () => {
    missing.gas = 0n;
    const { fees } = await testnetCost(context, { suites: true });
    const costs = Object.values(NEEDS).map(
      ({ wallets, used, gone }) => BigInt(wallets) * (used * node.gasPrice + gone),
    );
    const sum = costs.reduce((sum, cost) => sum + cost, 0n);
    expect(sum).toBeLessThanOrEqual(fees);
    expect(sum).toBeGreaterThan((fees * 95n) / 100n);
  });

  it("pay for everything if the page's amount or two thirds of it have arrived, whatever gas costs", async () => {
    for (const gasPrice of [10n ** 6n, 10n ** 7n, 10n ** 9n, 50n * 10n ** 9n]) {
      for (const { thirds, rise } of [
        { thirds: 2n, rise: 0n },
        // The price can also rise by a half after the owner has read the page.
        { thirds: 3n, rise: gasPrice / 2n },
      ]) {
        setUp();
        const { treasury, testInfra } = context.wallets;
        node.gasPrice = gasPrice;
        missing.gas = CONTRACTS + INFRA;
        let asked = 0;
        const funds = testnetFunds(context, () => false);
        const tools = { funds, runSuite, askForFunds: async () => void asked++ };
        await funds.refresh();
        add(treasury, (funds.asked * thirds) / 3n);
        const { attempt, waits } = attemptWith();
        await runStep("T1", attempt, tools);

        node.gasPrice += rise;
        // T2 to T4 deploy everything. What is left of that stays with the wallet that has done it.
        const deposit = costOf(INFRA, node.gasPrice);
        add(treasury, -CONTRACTS * node.gasPrice - deposit);
        add(testInfra as Wallet, deposit - INFRA * node.gasPrice);
        missing.gas = 0n;

        ran.length = 0;
        await runStep("T6", attempt, tools);
        const all = ["reports", "locks", "api", "web", "content"];
        expect({ gasPrice, ran, asked, waits, lines }).toEqual({ gasPrice, ran: all, asked: 0, waits: [], lines: [] });
        // Every test lock is still released after that, forty at a time.
        expect(node.balanceOf(treasury.account.address)).toBeGreaterThan(costOf(12_000_000n, node.gasPrice));
      }
    }
  });

  it("aren't enough to begin with if a single wei is missing", async () => {
    missing.gas = 0n;
    const funds = testnetFunds(context, () => false);
    await funds.refresh();
    const { treasury } = context.wallets;
    add(treasury, (funds.asked * 2n) / 3n - 1n);
    const { attempt, waits } = attemptWith({}, { onWait: () => add(treasury, 1n) });
    await runStep("T1", attempt, { funds });
    expect(waits).toEqual([{ note: "The balance is checked every minute", minutes: 1 }]);
  });

  it("are asked for again before the first suite if they can't pay for all of them, and later only if they're used up", async () => {
    missing.gas = 0n;
    const funds: Funds = testnetFunds(context, () => false);
    await funds.refresh();
    const [all, { treasury }] = [funds.asked / 3n, context.wallets];
    add(treasury, 2n * all - 1n);
    let asked = 0;
    const tools = { funds, runSuite, askForFunds: async () => void asked++ };
    await runStep("T6", attemptWith().attempt, tools);
    expect(asked).toBe(1);
    // A suite that failed is made again with what is left.
    const goesOn = () => runStep("T6", attemptWith({ suites: ["reports", "locks", "web"] }).attempt, tools);
    const left = node.balanceOf(treasury.account.address);
    add(treasury, all - left);
    await goesOn();
    expect(asked).toBe(1);
    add(treasury, -all / 10n);
    await goesOn();
    expect(asked).toBe(2);
  });
});
