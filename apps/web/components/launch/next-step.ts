import type { Launch } from "@kireal/service-shared/launch";
import { formatAmount, plural } from "../../lib/format";

export type Step = Launch["testnet"]["steps"][number];
export type Network = "testnet" | "mainnet";

const HOUR = 3_600;
/** The test network is watched for this long before anything goes to mainnet. */
const WATCHED = 24 * HOUR;
/** In wei. The site doesn't write out anything smaller. */
const LEAST = 10n ** 12n;

/**
 * How much ETH to ask for, with at most four digits. Every other amount on the site is rounded down, but here less
 * wouldn't be enough.
 */
export function askFor(wei: bigint): string {
  let digit = 1n;
  while (wei / digit >= 10_000n) digit *= 10n;
  const rounded = ((wei + digit - 1n) / digit) * digit;
  return formatAmount(rounded < LEAST ? LEAST : rounded, 18);
}

/** What the owner has to do next, or is waiting for. */
export type NextStep =
  | { readonly kind: "funds"; readonly network: Network; readonly address: string; readonly missing: bigint }
  | { readonly kind: "pricing" }
  | { readonly kind: "working" }
  | { readonly kind: "watching"; readonly hours: number | null }
  | { readonly kind: "failed"; readonly items: Launch["gate"]["items"] }
  | { readonly kind: "attention"; readonly steps: readonly Step[] }
  | { readonly kind: "live" };

export function nextStepOf({ testnet, gate, mainnet }: Launch, now: number): NextStep {
  if (testnet.state === "needs_agent" || mainnet.state === "needs_agent") {
    const steps = [...testnet.steps, ...mainnet.steps].filter(({ state }) => state === "needs_agent");
    return { kind: "attention", steps };
  }
  if (mainnet.state === "done") return { kind: "live" };
  if (mainnet.state === "running") return { kind: "working" };
  // The API only names this address after the checks have passed. This makes sure of it once more.
  if (mainnet.state === "waiting_for_funds" && gate.passed && mainnet.address) {
    // For this network it's what is still missing, and the balance isn't told.
    if (mainnet.requiredWei === null) return { kind: "pricing" };
    const missing = BigInt(mainnet.requiredWei);
    return missing > 0n
      ? { kind: "funds", network: "mainnet", address: mainnet.address, missing }
      : { kind: "working" };
  }
  if (testnet.state === "waiting_for_funds") {
    if (testnet.requiredWei === null) return { kind: "pricing" };
    const missing = BigInt(testnet.requiredWei) - BigInt(testnet.balanceWei);
    if (missing > 0n) return { kind: "funds", network: "testnet", address: testnet.address, missing };
  }
  if (testnet.state === "watching") {
    // This step says since when it has been running.
    const since = testnet.steps.find(({ id }) => id === "T7")?.at ?? null;
    const left = since === null ? 0 : Math.ceil((since + WATCHED - now) / HOUR);
    return { kind: "watching", hours: left > 0 ? left : null };
  }
  if (testnet.state === "done" && gate.checkedAt !== null) {
    const items = gate.items.filter(({ passed }) => !passed);
    if (items.length > 0) return { kind: "failed", items };
  }
  return { kind: "working" };
}

/** The sentences of docs/08 section 14, and of docs/15 section 5. */
export function titleOf(next: NextStep): string {
  switch (next.kind) {
    case "funds":
      return next.network === "testnet"
        ? `Send ${askFor(next.missing)} testnet ETH to deploy the contracts.`
        : `Ready for mainnet. Sending ${askFor(next.missing)} ETH to this address starts the mainnet deployment.`;
    case "pricing":
      return "Asking the network what the deployment costs.";
    case "working":
      return "Deploying and testing. Nothing to do.";
    case "watching":
      return `Watching the test network.${next.hours === null ? "" : ` ${plural(next.hours, "hour")} left.`}`;
    case "failed":
      return `${plural(next.items.length, "check")} didn't pass.`;
    case "attention":
      return "This step needs attention. Open the project with your coding agent and paste PROMPT.md.";
    case "live":
      return "Kireal's contracts are live.";
  }
}
