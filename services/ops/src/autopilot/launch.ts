import type { Address } from "@kireal/engine";
import type { Launch } from "@kireal/service-shared/launch";
import { getAddress } from "viem";
import type { Funds } from "./funds.ts";
import { type GateItem, UNCHECKED } from "./gate.ts";
import type { Machine } from "./steps.ts";

/** One of the two halves of the launch, in the process that runs it. */
export interface Half {
  readonly machine: Pick<Machine, "views" | "stateOf" | "detailOf">;
  readonly funds: Pick<Funds, "isKnown" | "asked" | "balance">;
  /** Where the owner sends the funds. */
  readonly address: Address;
}
export interface Halves {
  readonly testnet: Half | null;
  readonly mainnet: Half | null;
  /** What the other environment has said about its own half. */
  readonly peer: Launch | null;
  /** What was written down last, perhaps by another process. */
  readonly before?: Launch | null;
}

/** docs/11 section 9. What the launch page shows is made of this alone. `running` is the version of this process. */
export function launchOf(running: string, { testnet, mainnet, peer, before = null }: Halves): Launch | null {
  const first = testnet ? testnetOf(testnet, before) : peer?.testnet;
  // Production can't say anything before it has heard from the test network.
  if (!first) return null;
  return {
    commit: (testnet && checkedVersion(testnet)) ?? running,
    testnet: first,
    gate: testnet ? gateOf(testnet) : ownChecksOf(mainnet),
    mainnet: mainnet ? mainnetOf(mainnet) : (peer?.mainnet ?? NOTHING_YET),
  };
}

const NOTHING_YET: Launch["mainnet"] = { state: "locked", address: null, requiredWei: null, steps: [] };
const needsAgent = ({ machine }: Half) => machine.views.some(({ state }) => state === "needs_agent");

/** With its checksum, so that a wallet notices if somebody mistypes it. */
const whereToPay = ({ address }: Half) => getAddress(address);

function testnetOf(half: Half, before: Launch | null): Launch["testnet"] {
  const { machine, funds } = half;
  const isDone = (id: string) => machine.stateOf(id) === "done";
  let state: Launch["testnet"]["state"] = "running";
  if (needsAgent(half)) state = "needs_agent";
  else if (!isDone("T1")) state = "waiting_for_funds";
  else if (isDone("T7") && checkedAt(half) !== null) state = "done";
  else if (isDone("T6")) state = "watching";
  return {
    state,
    address: whereToPay(half),
    // Null is an amount that nobody knows yet. It must never look like nothing.
    requiredWei: funds.isKnown ? String(funds.asked) : null,
    balanceWei: funds.balance === null ? (before?.testnet.balanceWei ?? "0") : String(funds.balance),
    steps: machine.views,
  };
}

const checkedAt = ({ machine }: Half) => (machine.detailOf("T8").checkedAt as number | undefined) ?? null;
const itemsOf = ({ machine }: Half, step: string) => machine.detailOf(step).items as GateItem[] | undefined;

/**
 * The version that has passed all checks for mainnet, or null if none has. Once the launch is over, a newer one doesn't
 * make them again. Then this is still the older one, so that they never count for a version that they aren't about.
 */
const checkedVersion = ({ machine }: Half): string | null =>
  machine.stateOf("T8") === "done" ? (machine.detailOf("T8").commit ?? "unknown") : null;
const gateOf = (half: Half): Launch["gate"] => ({
  passed: half.machine.stateOf("T8") === "done",
  checkedAt: checkedAt(half),
  items: itemsOf(half, "T8") ?? [...UNCHECKED],
});
/** Only for the other environment, which puts these checks into the whole list. */
const ownChecksOf = (half: Half | null): Launch["gate"] => ({
  passed: false,
  checkedAt: null,
  items: (half && itemsOf(half, "M1")) ?? [],
});

function mainnetOf(half: Half): Launch["mainnet"] {
  const { machine, funds } = half;
  const steps = machine.views;
  if (machine.stateOf("M1") !== "done") {
    // Nobody should send funds before every check has passed.
    return { ...NOTHING_YET, state: needsAgent(half) ? "needs_agent" : "locked", steps };
  }
  let state: Launch["mainnet"]["state"] = "running";
  if (needsAgent(half)) state = "needs_agent";
  else if (machine.stateOf("M2") !== "done") state = "waiting_for_funds";
  else if (machine.stateOf("M5") === "done") state = "done";
  return { state, address: whereToPay(half), requiredWei: missingFrom(funds), steps };
}

/** The page has no balance for mainnet, so this is what still has to come. Null as long as nobody knows it. */
function missingFrom(funds: Half["funds"]): string | null {
  if (!funds.isKnown || funds.balance === null) return null;
  return String(funds.asked > funds.balance ? funds.asked - funds.balance : 0n);
}
