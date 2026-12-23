import type { Log } from "@kireal/service-shared/log";
import type { OpsContext } from "../context.ts";
import { readArtifact } from "../lib/artifacts.ts";
import { hasCode, infraGas } from "../lib/infra-state.ts";
import { CANARY_AMOUNT, CANARY_GAS, canaryIsLocked } from "./canary.ts";

/** What one round of all suites used in the rehearsal, with the locks that are released afterwards. */
const SUITES = { gas: 350_000_000n, value: 4n * 10n ** 15n };
const HOUR_MS = 3_600_000;

/** In wei. */
export interface Cost {
  readonly fees: bigint;
  /** What is locked or sold on top of the fees. */
  readonly value: bigint;
}

const CONTRACTS = [
  ["KirealMath", "math"],
  ["KirealLocks", "locks"],
  ["KirealReports", "reports"],
] as const;

/** Gas for those of the three contracts that aren't there yet, by the estimate of the network itself. */
async function contractsGas({ client, contracts, env, wallets }: OpsContext): Promise<bigint> {
  const account = wallets.treasury.account.address;
  const gas = await Promise.all(
    CONTRACTS.map(async ([name, key]) => {
      if (await hasCode(client, contracts[key])) return 0n;
      return client.estimateGas({ account, data: readArtifact(env.CONTRACTS_DIR, name).bytecode });
    }),
  );
  return gas.reduce((sum, value) => sum + value, 0n);
}

/** docs/10 section 7: everything that the test network still needs. */
export async function testnetCost(context: OpsContext, { suites }: { readonly suites: boolean }): Promise<Cost> {
  const [price, contracts, infra] = await Promise.all([
    context.client.getGasPrice(),
    contractsGas(context),
    infraGas(context),
  ]);
  const gas = contracts + infra + (suites ? SUITES.gas : 0n);
  return { fees: gas * price + (suites ? SUITES.value : 0n), value: 0n };
}
export async function mainnetCost(context: OpsContext): Promise<Cost> {
  const [price, contracts, isLocked] = await Promise.all([
    context.client.getGasPrice(),
    contractsGas(context),
    canaryIsLocked(context),
  ]);
  return { fees: (contracts + CANARY_GAS) * price, value: isLocked ? 0n : CANARY_AMOUNT };
}

/** What Kireal has for a network, and how much it should be. The launch page shows both. */
export class Funds {
  balance = 0n;
  private cost: Cost | null = null;
  private costAt = 0;

  constructor(
    private readonly read: { readonly balance: () => Promise<bigint>; readonly cost: () => Promise<Cost> },
    private readonly log: Log,
  ) {}

  /** Three times the fees, so that prices can rise before the funds arrive (docs/10 section 7). */
  get asked(): bigint {
    return this.times(3n);
  }
  get areEnough(): boolean {
    return this.cost !== null && this.balance >= this.times(2n);
  }
  /** Whether they don't even cover what is left at today's prices. */
  get areShort(): boolean {
    return this.cost !== null && this.balance < this.times(1n);
  }
  private times(factor: bigint): bigint {
    return this.cost ? factor * this.cost.fees + this.cost.value : 0n;
  }

  /** Reads the balance, and once an hour also what everything costs. A node that doesn't answer changes nothing. */
  async refresh({ again = false } = {}): Promise<void> {
    try {
      this.balance = await this.read.balance();
      if (this.cost && !again && Date.now() - this.costAt < HOUR_MS) return;
      this.cost = await this.read.cost();
      this.costAt = Date.now();
    } catch (err) {
      this.log.warn({ err }, "couldn't look at the funds");
    }
  }
}
