import type { Launch } from "@kireal/service-shared/launch";
import { describe, expect, it } from "vitest";
import { askFor, nextStepOf, titleOf } from "./next-step";

const NOW = 1_800_000_000;
const ETH = 10n ** 18n;
// The capital letters are a checksum. Nobody may lose them on the way to the page.
const TESTNET = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";
const MAINNET = "0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359";

const step = (id: string, state: "pending" | "running" | "done" | "needs_agent", at: number | null = null) => ({
  id,
  state,
  tx: null,
  note: null,
  at,
});
const item = (id: string, passed: boolean) => ({ id, label: id, passed, detail: "" });

interface Change {
  readonly testnet?: Partial<Launch["testnet"]>;
  readonly gate?: Partial<Launch["gate"]>;
  readonly mainnet?: Partial<Launch["mainnet"]>;
}
/** The test network is done, its checks haven't run, and mainnet is still closed. */
const launch = ({ testnet, gate, mainnet }: Change = {}): Launch => ({
  commit: "9b55cc6",
  testnet: { state: "done", address: TESTNET, requiredWei: "0", balanceWei: "0", steps: [], ...testnet },
  gate: { passed: false, checkedAt: null, items: [], ...gate },
  mainnet: { state: "locked", address: null, requiredWei: null, steps: [], ...mainnet },
});
const title = (change: Change) => titleOf(nextStepOf(launch(change), NOW));

describe("askFor", () => {
  it("never asks for less than what is needed", () => {
    expect(askFor(12_345_678_000_000_000n)).toBe("0.01235");
    expect(askFor(10_000_000_000_000_001n)).toBe("0.01001");
    expect(askFor(ETH + 1n)).toBe("1.001");
    expect(askFor(1n)).toBe("0.000001");
  });

  it("doesn't change an amount that is short already", () => {
    expect(askFor(5n * 10n ** 16n)).toBe("0.05");
    expect(askFor(1_234n * 10n ** 14n)).toBe("0.1234");
    expect(askFor(2n * ETH)).toBe("2");
  });

  it("is enough for every amount, and at most a thousandth too much", () => {
    for (let wei = LEAST; wei < 1_000n * ETH; wei = (wei * 17n) / 13n + 7n) {
      const [whole = "0", fraction = ""] = askFor(wei).split(".");
      const asked = BigInt(whole + fraction.padEnd(18, "0"));
      expect(asked).toBeGreaterThanOrEqual(wei);
      expect((asked - wei) * 1_000n).toBeLessThanOrEqual(wei);
    }
  });
});
const LEAST = 10n ** 12n;

describe("nextStepOf", () => {
  it("asks for the part of the testnet funds that is missing", () => {
    const testnet = { state: "waiting_for_funds", requiredWei: String(ETH / 20n), balanceWei: "0" } as const;
    expect(title({ testnet })).toBe("Send 0.05 testnet ETH to deploy the contracts.");
    const partly = { ...testnet, balanceWei: String(ETH / 50n + 1n) };
    expect(nextStepOf(launch({ testnet: partly }), NOW)).toMatchObject({
      address: TESTNET,
      missing: 3n * 10n ** 16n - 1n,
    });
    expect(title({ testnet: partly })).toBe("Send 0.03 testnet ETH to deploy the contracts.");
    // The autopilot only looks once a minute.
    expect(title({ testnet: { ...testnet, balanceWei: String(ETH) } })).toBe("Deploying and testing. Nothing to do.");
  });

  it("names no amount before the network has said what everything costs", () => {
    const pricing = "Asking the network what the deployment costs.";
    const waiting = { state: "waiting_for_funds", requiredWei: null } as const;
    expect(title({ testnet: waiting })).toBe(pricing);
    const passed = { passed: true, checkedAt: NOW };
    expect(title({ gate: passed, mainnet: { ...waiting, address: MAINNET } })).toBe(pricing);
    // What is missing there can also be nothing, once the funds have arrived.
    expect(title({ gate: passed, mainnet: { ...waiting, address: MAINNET, requiredWei: "0" } })).toBe(
      "Deploying and testing. Nothing to do.",
    );
  });

  it("counts the hours that the test network is still watched", () => {
    const watching = (since: number | null) =>
      title({ testnet: { state: "watching", steps: [step("T6", "done", NOW), step("T7", "running", since)] } });
    expect(watching(NOW)).toBe("Watching the test network. 24 hours left.");
    expect(watching(NOW - 3_601)).toBe("Watching the test network. 23 hours left.");
    expect(watching(NOW - 86_399)).toBe("Watching the test network. 1 hour left.");
    expect(watching(NOW - 86_400)).toBe("Watching the test network.");
    expect(watching(null)).toBe("Watching the test network.");
  });

  it("names the checks that failed, but only after all of them have run", () => {
    const items = [item("a", true), item("b", false), item("c", false)];
    expect(title({ gate: { checkedAt: NOW, items } })).toBe("2 checks didn't pass.");
    expect(title({ gate: { checkedAt: NOW, items: items.slice(0, 2) } })).toBe("1 check didn't pass.");
    expect(title({ gate: { items } })).toBe("Deploying and testing. Nothing to do.");
    expect(title({ testnet: { state: "running" }, gate: { checkedAt: NOW, items } })).toMatch(/^Deploying/);
  });

  it("only names the mainnet address when the checks have passed", () => {
    const mainnet = { state: "waiting_for_funds", address: MAINNET, requiredWei: "4512345678901234" } as const;
    const passed = { passed: true, checkedAt: NOW };
    expect(title({ gate: passed, mainnet })).toBe(
      "Ready for mainnet. Sending 0.004513 ETH to this address starts the mainnet deployment.",
    );
    expect(nextStepOf(launch({ gate: passed, mainnet }), NOW)).toMatchObject({ network: "mainnet", address: MAINNET });
    for (const change of [
      { mainnet },
      { gate: passed, mainnet: { ...mainnet, address: null } },
      { gate: passed, mainnet: { ...mainnet, state: "locked" } },
    ] as const) {
      expect(nextStepOf(launch(change), NOW)).toEqual({ kind: "working" });
    }
  });

  it("puts trouble before everything else, so that nobody sends funds in the meantime", () => {
    const trouble = step("T7", "needs_agent", NOW);
    const change: Change = {
      testnet: { state: "needs_agent", steps: [step("T6", "done"), trouble] },
      gate: { passed: true, checkedAt: NOW },
      mainnet: { state: "waiting_for_funds", address: MAINNET, requiredWei: "1" },
    };
    expect(nextStepOf(launch(change), NOW)).toEqual({ kind: "attention", steps: [trouble] });
    expect(title({ mainnet: { state: "needs_agent" } })).toBe(
      "This step needs attention. Open the project with your coding agent and paste PROMPT.md.",
    );
  });

  it("follows mainnet to its end", () => {
    expect(title({ mainnet: { state: "running" } })).toBe("Deploying and testing. Nothing to do.");
    expect(title({ mainnet: { state: "done" } })).toBe("Kireal's contracts are live.");
  });
});
