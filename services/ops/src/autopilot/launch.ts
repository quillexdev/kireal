import type { Address } from "@kireal/engine";
import type { Launch } from "@kireal/service-shared/launch";
import type { Funds } from "./funds.ts";
import { type GateItem, UNCHECKED } from "./gate.ts";
import type { Machine } from "./steps.ts";

/** One of the two halves of the launch, in the process that runs it. */
export interface Half {
  readonly machine: Pick<Machine, "views" | "stateOf" | "detailOf">;
  readonly funds: Pick<Funds, "asked" | "balance">;
  /** Where the owner sends the funds. */
  readonly address: Address;
}

/** docs/11 section 9. What the launch page shows is made of this alone. */
export function launchOf(
  commit: string,
  {
    testnet,
    mainnet,
    peer,
  }: { readonly testnet: Half | null; readonly mainnet: Half | null; readonly peer: Launch | null },
): Launch | null {
  const first = testnet ? testnetOf(testnet) : peer?.testnet;
  // Production can't say anything before it has heard from the test network.
  if (!first) return null;
  return {
    commit,
    testnet: first,
    gate: testnet ? gateOf(testnet) : ownChecksOf(mainnet),
    mainnet: mainnet ? mainnetOf(mainnet) : (peer?.mainnet ?? NOTHING_YET),
  };
}

const NOTHING_YET: Launch["mainnet"] = { state: "locked", address: null, requiredWei: null, steps: [] };
const needsAgent = ({ machine }: Half) => machine.views.some(({ state }) => state === "needs_agent");

function testnetOf(half: Half): Launch["testnet"] {
  const { machine, funds, address } = half;
  const isDone = (id: string) => machine.stateOf(id) === "done";
  let state: Launch["testnet"]["state"] = "running";
  if (needsAgent(half)) state = "needs_agent";
  else if (!isDone("T1")) state = "waiting_for_funds";
  else if (isDone("T7") && checkedAt(half) !== null) state = "done";
  else if (isDone("T6")) state = "watching";
  return { state, address, requiredWei: String(funds.asked), balanceWei: String(funds.balance), steps: machine.views };
}

const checkedAt = ({ machine }: Half) => (machine.detailOf("T8").checkedAt as number | undefined) ?? null;
const itemsOf = ({ machine }: Half, step: string) => machine.detailOf(step).items as GateItem[] | undefined;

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
  const { machine, funds, address } = half;
  const steps = machine.views;
  if (machine.stateOf("M1") !== "done") {
    // Nobody should send funds before every check has passed.
    return { ...NOTHING_YET, state: needsAgent(half) ? "needs_agent" : "locked", steps };
  }
  let state: Launch["mainnet"]["state"] = "running";
  if (needsAgent(half)) state = "needs_agent";
  else if (machine.stateOf("M2") !== "done") state = "waiting_for_funds";
  else if (machine.stateOf("M5") === "done") state = "done";
  // The page has no balance for this network, so this is what is still missing.
  const missing = funds.asked > funds.balance ? funds.asked - funds.balance : 0n;
  return { state, address, requiredWei: String(missing), steps };
}
