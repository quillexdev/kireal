import { type Launch, launchSchema } from "@kireal/service-shared/launch";
import { describe, expect, it } from "vitest";
import { type Half, launchOf } from "./launch.ts";
import type { Detail, StepView } from "./steps.ts";

const COMMIT = "a".repeat(40);
/** The first example of EIP-55, which says where the capital letters are. */
const CHECKSUM = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";
const ADDRESS = "0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed";
type States = Readonly<Record<string, StepView["state"]>>;

/** A half of the launch in which some steps have got this far. */
function half(
  ids: string,
  states: States,
  {
    asked = 30n,
    balance = 0n,
    isKnown = true,
    details = {},
  }: {
    readonly asked?: bigint;
    readonly balance?: bigint | null;
    readonly isKnown?: boolean;
    readonly details?: Readonly<Record<string, Detail>>;
  } = {},
): Half {
  const all = ids.split(" ");
  const stateOf = (id: string) => states[id] ?? "pending";
  return {
    address: ADDRESS,
    funds: { asked, balance, isKnown },
    machine: {
      views: all.map((id) => ({ id, state: stateOf(id), tx: null, note: null, at: null })),
      stateOf,
      detailOf: (id) => details[id] ?? {},
    },
  };
}
const done = (ids: string): States => Object.fromEntries(ids.split(" ").map((id) => [id, "done"]));
const TESTNET = "T1 T2 T3 T4 T5 T6 T7 T8";
const MAINNET = "M1 M2 M3 M4 M5";
const testnet = (states: States, rest?: Parameters<typeof half>[2]) => half(TESTNET, states, rest);
const mainnet = (states: States, rest?: Parameters<typeof half>[2]) => half(MAINNET, states, rest);
/** What the page gets, after the check that the API's description makes. */
const launch = (first: Half | null, second: Half | null, peer: Launch | null = null, before: Launch | null = null) =>
  launchSchema.parse(launchOf(COMMIT, { testnet: first, mainnet: second, peer, before }));
/** What it gets while the network hasn't said anything yet. */
const UNKNOWN = { asked: 0n, balance: null, isKnown: false };

describe("the test network on the launch page", () => {
  const stateFor = (states: States, details = {}) => launch(testnet(states, { details }), null).testnet.state;

  it("asks for funds until the first step is done, and again when they're used up", () => {
    expect(stateFor({ T1: "waiting" })).toBe("waiting_for_funds");
    expect(stateFor({ ...done("T2 T3"), T1: "waiting", T4: "running" })).toBe("waiting_for_funds");
    expect(launch(testnet({}, { asked: 31n, balance: 7n }), null).testnet).toMatchObject({
      address: CHECKSUM,
      requiredWei: "31",
      balanceWei: "7",
    });
  });
  it("names no amount before the network has said one, and keeps the balance that was read last", () => {
    expect(launch(testnet({}, UNKNOWN), null).testnet.requiredWei).toBeNull();
    // The balance can arrive before the costs.
    const half = testnet({}, { ...UNKNOWN, balance: 7n });
    expect(launch(half, null).testnet).toMatchObject({ requiredWei: null, balanceWei: "7" });
    const before = launch(half, null);
    expect(launch(testnet({}, UNKNOWN), null, null, before).testnet).toMatchObject({
      requiredWei: null,
      balanceWei: "7",
    });
  });
  it("runs, watches, and is done once the checks for mainnet have run", () => {
    expect(stateFor(done("T1"))).toBe("running");
    expect(stateFor({ ...done("T1 T2 T3 T4 T5"), T6: "running" })).toBe("running");
    expect(stateFor({ ...done("T1 T2 T3 T4 T6"), T5: "waiting", T7: "running" })).toBe("watching");
    expect(stateFor({ ...done("T1 T2 T3 T4 T6 T7"), T8: "running" })).toBe("watching");
    expect(stateFor({ ...done("T1 T2 T3 T4 T6 T7"), T8: "waiting" }, { T8: { checkedAt: 5 } })).toBe("done");
  });
  it("needs an agent as soon as one step does", () => {
    expect(stateFor({ ...done("T1 T2 T3 T4 T6"), T5: "needs_agent", T7: "running" })).toBe("needs_agent");
  });
});

describe("the checks for mainnet", () => {
  it("are listed before they have run, and only pass with their step", () => {
    const { gate } = launch(testnet(done("T1")), null);
    expect(gate).toMatchObject({ passed: false, checkedAt: null });
    expect(gate.items).toHaveLength(9);
    expect(gate.items.some(({ passed }) => passed)).toBe(false);

    const items = [{ id: "nodes", label: "Two nodes", passed: true, detail: "a and b" }];
    const details = { T8: { commit: COMMIT, items, checkedAt: 99 } };
    expect(launch(testnet({ T8: "waiting" }, { details }), null).gate).toEqual({ passed: false, checkedAt: 99, items });
    expect(launch(testnet({ T8: "done" }, { details }), null).gate).toEqual({ passed: true, checkedAt: 99, items });
  });
  it("stay with the version that has passed them, because after the launch a newer one doesn't make them again", () => {
    const old = "b".repeat(40);
    const recordOf = (state: StepView["state"], detail: Detail) => {
      const { commit, gate } = launch(testnet({ ...done("T1 T6 T7"), T8: state }, { details: { T8: detail } }), null);
      return { commit, passed: gate.passed };
    };
    expect(recordOf("done", { commit: old })).toEqual({ commit: old, passed: true });
    expect(recordOf("done", { commit: COMMIT })).toEqual({ commit: COMMIT, passed: true });
    expect(recordOf("waiting", { commit: COMMIT })).toEqual({ commit: COMMIT, passed: false });
    // Nobody knows which version this was about, so it mustn't look like the one that runs.
    expect(recordOf("done", {}).commit).not.toBe(COMMIT);
  });
});

describe("mainnet on the launch page", () => {
  it("names no address before every check has passed", () => {
    for (const states of [{}, { M1: "running" }, { M1: "waiting" }] as States[]) {
      expect(launch(testnet({}), mainnet(states)).mainnet).toMatchObject({
        state: "locked",
        address: null,
        requiredWei: null,
      });
    }
    const stuck = launch(testnet({}), mainnet({ M1: "needs_agent" })).mainnet;
    expect(stuck).toMatchObject({ state: "needs_agent", address: null, requiredWei: null });
  });
  it("then asks for what is still missing", () => {
    const { mainnet: waiting } = launch(
      testnet({}),
      mainnet({ ...done("M1"), M2: "waiting" }, { asked: 30n, balance: 12n }),
    );
    expect(waiting).toMatchObject({ state: "waiting_for_funds", address: CHECKSUM, requiredWei: "18" });
    const paid = launch(testnet({}), mainnet({ ...done("M1 M2"), M3: "running" }, { asked: 30n, balance: 40n }));
    expect(paid.mainnet).toMatchObject({ state: "running", requiredWei: "0" });
    expect(launch(testnet({}), mainnet({ ...done("M1 M2 M3"), M4: "needs_agent" })).mainnet.state).toBe("needs_agent");
    expect(launch(testnet({}), mainnet(done(MAINNET))).mainnet.state).toBe("done");
  });
  it("never names an amount that nobody knows, because the owner would send that", () => {
    const states = { ...done("M1"), M2: "waiting" } as const;
    for (const funds of [UNKNOWN, { ...UNKNOWN, balance: 5n }, { asked: 30n, balance: null }]) {
      const { mainnet: waiting } = launch(testnet({}), mainnet(states, funds));
      expect(waiting).toMatchObject({ state: "waiting_for_funds", address: CHECKSUM, requiredWei: null });
    }
  });
  it("comes from production, as far as staging knows", () => {
    expect(launch(testnet({}), null).mainnet).toEqual({ state: "locked", address: null, requiredWei: null, steps: [] });
    const peer = launch(testnet({}), mainnet({ ...done("M1"), M2: "waiting" }));
    expect(launch(testnet({}), null, peer).mainnet).toEqual(peer.mainnet);
  });
});

describe("what production tells staging", () => {
  it("is nothing before it has heard from the test network", () => {
    expect(launchOf(COMMIT, { testnet: null, mainnet: mainnet({}), peer: null })).toBeNull();
  });
  it("has its own checks, but never says that all of them passed", () => {
    const items = [{ id: "nodes", label: "Two nodes", passed: true, detail: "a and b" }];
    const peer = launch(testnet(done("T1 T2")), null);
    const own = launch(null, mainnet({ M1: "waiting" }, { details: { M1: { items } } }), peer);
    expect(own.gate).toEqual({ passed: false, checkedAt: null, items });
    expect(own.testnet).toEqual(peer.testnet);
    expect(launch(null, mainnet({}), peer).gate.items).toEqual([]);
  });
});
