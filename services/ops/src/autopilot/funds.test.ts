import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OpsContext } from "../context.ts";
import type { Wallet } from "../lib/wallets.ts";
import { type Cost, Funds, testnetFunds } from "./funds.ts";
import { attemptWith, FakeNode, type LocalServer, moneyOn, warnings } from "./testing.ts";
import { refill } from "./testnet.ts";

const { log } = warnings();
/** What a network says now. Without an answer, asking fails. */
const said: { balance?: bigint; cost?: Cost } = {};
beforeEach(() => {
  delete said.balance;
  delete said.cost;
});
const answer = <T>(value: T | undefined): Promise<T> =>
  value === undefined ? Promise.reject(new Error("No answer")) : Promise.resolve(value);
const newFunds = () => new Funds({ balance: () => answer(said.balance), cost: () => answer(said.cost) }, log);
const COST = { fees: 100n, value: 7n };

describe("the funds for a network", () => {
  it("are unknown until the network has said what everything costs, and never look like nothing", async () => {
    const funds = newFunds();
    const expectUnknown = (balance: bigint | null) => {
      expect(funds).toMatchObject({ isKnown: false, areEnough: false, areShort: false, balance });
      expect(() => funds.asked).toThrow("The network hasn't said yet what everything costs");
    };
    expectUnknown(null);
    await funds.refresh();
    expectUnknown(null);
    said.balance = 1_000n;
    await funds.refresh();
    expectUnknown(1_000n);
    said.cost = COST;
    await funds.refresh();
    expect(funds).toMatchObject({ isKnown: true, areEnough: true, areShort: false, balance: 1_000n, asked: 307n });
    // Afterwards, a node that doesn't answer changes nothing.
    delete said.balance;
    await funds.refresh({ again: true });
    expect(funds).toMatchObject({ isKnown: true, balance: 1_000n, asked: 307n });
  });

  it("are asked for with room for higher prices, are enough with less, and are short when they can't pay", async () => {
    said.cost = COST;
    for (const [balance, areEnough, areShort] of [
      [307n, true, false],
      [207n, true, false],
      [206n, false, false],
      [107n, false, false],
      [106n, false, true],
      [0n, false, true],
    ] as const) {
      said.balance = balance;
      const funds = newFunds();
      await funds.refresh();
      expect(funds, String(balance)).toMatchObject({ areEnough, areShort, asked: 307n });
    }
  });
});

describe("a step that needs funds", () => {
  const refillWith = async (balance: bigint, options?: { isBeginning: boolean }) => {
    said.balance = balance;
    let asked = 0;
    const askForFunds = async () => void asked++;
    const { attempt, waits } = attemptWith({}, { onWait: () => Object.assign(said, { cost: COST }) });
    await refill(attempt, { funds: newFunds(), askForFunds }, options);
    return { asked, waits: waits.length };
  };
  it("asks the owner again only if they can't pay for what is left", async () => {
    said.cost = COST;
    expect(await refillWith(107n)).toEqual({ asked: 0, waits: 0 });
    expect(await refillWith(106n)).toEqual({ asked: 1, waits: 0 });
    // Before something that sets aside a lot at once, there has to be as much as at the start.
    expect(await refillWith(207n, { isBeginning: true })).toEqual({ asked: 0, waits: 0 });
    expect(await refillWith(206n, { isBeginning: true })).toEqual({ asked: 1, waits: 0 });
  });
  it("first waits until the network says what is needed", async () => {
    expect(await refillWith(107n)).toEqual({ asked: 0, waits: 1 });
    delete said.cost;
    expect(await refillWith(0n)).toEqual({ asked: 1, waits: 1 });
  });
});

describe("the funds for the test network", () => {
  let node: FakeNode;
  let server: LocalServer;
  beforeEach(async () => {
    node = new FakeNode();
    server = await node.serve();
  });
  afterEach(() => server.close());

  it("also are what the suites have left in their wallets", async () => {
    const context = { ...moneyOn(server.url), env: { APP_ENV: "staging" }, log } as unknown as OpsContext;
    const { canary, testInfra, tests, treasury } = context.wallets;
    const own = [treasury, testInfra as Wallet, ...tests];
    for (const [i, wallet] of own.entries()) node.add(wallet.account.address, 10n ** BigInt(i));
    // This one belongs to mainnet.
    node.add((canary as Wallet).account.address, 5n);
    const funds = testnetFunds(context, () => false);
    await funds.refresh();
    expect([own.length, funds.balance]).toEqual([12, 111_111_111_111n]);
  });
});
