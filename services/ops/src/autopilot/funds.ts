import type { Log } from "@kireal/service-shared/log";
import type { OpsContext } from "../context.ts";
import { readArtifact } from "../lib/artifacts.ts";
import { hasCode, infraGas } from "../lib/infra-state.ts";
import type { Wallet } from "../lib/wallets.ts";
import { CANARY_AMOUNT, CANARY_GAS, canaryHolds, canaryIsLocked } from "./canary.ts";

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
async function mainnetCost(context: OpsContext): Promise<Cost> {
  const [price, contracts, isLocked] = await Promise.all([
    context.client.getGasPrice(),
    contractsGas(context),
    canaryIsLocked(context),
  ]);
  return { fees: (contracts + CANARY_GAS) * price, value: isLocked ? 0n : CANARY_AMOUNT };
}

/**
 * What there is for the test network. What the suites have left in their wallets counts: the Treasury takes it back
 * before the next one.
 */
export function testnetFunds(context: OpsContext, isTested: () => boolean): Funds {
  const { testInfra, tests, treasury } = context.wallets;
  return new Funds(
    {
      balance: () => balanceOf(context, [treasury, ...(testInfra ? [testInfra] : []), ...tests]),
      cost: () => testnetCost(context, { suites: !isTested() }),
    },
    context.log,
  );
}
/** What there is for mainnet, with what the canary already has. */
export function mainnetFunds(context: OpsContext): Funds {
  return new Funds(
    {
      balance: async () => (await balanceOf(context, [context.wallets.treasury])) + (await canaryHolds(context)),
      cost: () => mainnetCost(context),
    },
    context.log,
  );
}
async function balanceOf({ client }: OpsContext, wallets: readonly Wallet[]): Promise<bigint> {
  const balances = await Promise.all(wallets.map(({ account: { address } }) => client.getBalance({ address })));
  return balances.reduce((sum, value) => sum + value, 0n);
}

/** What Kireal has for a network, and how much it should be. The launch page shows both. */
export class Funds {
  /** Null until the network has said it. */
  balance: bigint | null = null;
  private cost: Cost | null = null;
  private costAt = 0;

  constructor(
    private readonly read: { readonly balance: () => Promise<bigint>; readonly cost: () => Promise<Cost> },
    private readonly log: Log,
  ) {}

  /** Whether the network has said what everything costs. Before that, there is no amount that anybody could be told. */
  get isKnown(): boolean {
    return this.cost !== null;
  }
  /** Three times the fees, so that prices can rise before the funds arrive (docs/10 section 7). */
  get asked(): bigint {
    return this.times(3n);
  }
  /** Whether everything can begin. Whatever sends transactions sets aside at most twice what they cost. */
  get areEnough(): boolean {
    return this.isKnown && this.has >= this.times(2n);
  }
  /** Whether they don't even cover what is left at today's prices. */
  get areShort(): boolean {
    return this.isKnown && this.has < this.times(1n);
  }
  private get has(): bigint {
    return this.balance ?? 0n;
  }
  private times(factor: bigint): bigint {
    if (!this.cost) throw new Error("The network hasn't said yet what everything costs");
    return factor * this.cost.fees + this.cost.value;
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
