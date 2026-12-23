import { settings } from "@kireal/db";
import type { Address } from "@kireal/engine";
import { LAUNCH_KEY, type Launch, launchSchema } from "@kireal/service-shared/launch";
import { sleep } from "@kireal/service-shared/shutdown";
import { acceptance } from "../commands/acceptance.ts";
import { type OpsContext, recorded } from "../context.ts";
import { canaryHolds } from "./canary.ts";
import { Funds, mainnetCost, testnetCost } from "./funds.ts";
import type { GateItem, Seen } from "./gate.ts";
import { type Half, launchOf } from "./launch.ts";
import { mainnetSteps } from "./mainnet.ts";
import { readPeer } from "./peer.ts";
import { Machine } from "./steps.ts";
import { testnetSteps } from "./testnet.ts";

/** How often staging and production ask each other how far they are. */
const EXCHANGE_MS = 30_000;
/** How long to wait for the first answer. The other environment may not run yet. */
const FIRST_ANSWER_MS = 120_000;

interface RunningHalf extends Half {
  readonly machine: Machine;
  readonly funds: Funds;
}

/**
 * docs/15 section 5: brings Kireal from an empty wallet to the test network and to mainnet. Staging runs the first
 * half, production the second one, and the rehearsal both.
 */
export class Autopilot {
  private readonly testnet: RunningHalf | null;
  private readonly mainnet: RunningHalf | null;
  /** What the other environment has said last. */
  private peer: Launch | null = null;
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly context: OpsContext) {
    const { alarms, env, client, wallets, log } = context;
    const address = wallets.treasury.account.address.toLowerCase() as Address;
    const treasury = () => client.getBalance({ address });
    const common = { alarms, db: context.database.db, log, life: context.life, commit: env.APP_COMMIT };
    const machineTools = { ...common, changed: () => this.write() };
    const toolsFor = (funds: Funds, half: () => RunningHalf | null, first: string) => ({
      funds,
      runSuite: (name: string) => this.runSuite(name),
      refill: async () => {
        await funds.refresh({ again: true });
        if (funds.areShort) await half()?.machine.again(first);
      },
    });

    const testnet = () => this.testnet;
    const testnetFunds = new Funds(
      {
        balance: treasury,
        cost: () => testnetCost(context, { suites: testnet()?.machine.stateOf("T6") !== "done" }),
      },
      log,
    );
    this.testnet =
      env.APP_ENV === "production"
        ? null
        : {
            address,
            funds: testnetFunds,
            machine: new Machine(
              testnetSteps(context, { ...toolsFor(testnetFunds, testnet, "T1"), seen: () => this.seen() }),
              machineTools,
            ),
          };

    const mainnet = () => this.mainnet;
    const mainnetFunds = new Funds(
      {
        balance: async () => (await treasury()) + (await canaryHolds(context)),
        cost: () => mainnetCost(context),
      },
      log,
    );
    this.mainnet =
      env.APP_ENV === "staging"
        ? null
        : {
            address,
            funds: mainnetFunds,
            machine: new Machine(mainnetSteps(context, toolsFor(mainnetFunds, mainnet, "M2")), machineTools),
          };
  }

  /** Runs until every step of this environment is done. A step that needs an agent waits for one. */
  async run(): Promise<void> {
    const { testnet, mainnet } = this;
    await this.load();
    // A new version changes nothing about a launch that is over.
    if ((mainnet?.machine.stateOf("M5") ?? this.peer?.mainnet.state) !== "done") {
      await testnet?.machine.renew();
      await mainnet?.machine.renew();
    }
    await this.write();
    const inOrder = async ({ machine }: RunningHalf, ids: readonly string[]) => {
      for (const id of ids) await machine.finish(id);
    };
    await Promise.all([
      testnet &&
        inOrder(testnet, ["T1", "T2", "T3", "T4"]).then(() =>
          // Block explorers can take a day, and nothing else has to wait for them.
          Promise.all([testnet.machine.finish("T5"), inOrder(testnet, ["T6", "T7", "T8"])]),
        ),
      mainnet && inOrder(mainnet, ["M1", "M2", "M3", "M4", "M5"]),
    ]);
  }

  /** Keeps asking the other environment how far it is, for as long as this process lives. */
  async exchange(): Promise<void> {
    if (this.testnet && this.mainnet) return;
    const { signal } = this.context.life;
    while (!signal.aborted) {
      await this.askPeer();
      await this.write();
      await sleep(EXCHANGE_MS, signal);
    }
  }

  /** Reads what this environment has reached, and asks the other one. */
  async load(): Promise<void> {
    await this.testnet?.machine.load();
    await this.mainnet?.machine.load();
    if (this.testnet && this.mainnet) return;
    const { signal } = this.context.life;
    for (let waited = 0; !(await this.askPeer()) && waited < FIRST_ANSWER_MS; waited += 10_000) {
      await sleep(10_000, signal);
      signal.throwIfAborted();
    }
  }

  /** Whether the other environment has answered. */
  private async askPeer(): Promise<boolean> {
    try {
      this.peer = (await readPeer(this.context)) ?? this.peer;
      return true;
    } catch (err) {
      this.context.log.warn({ err }, "couldn't ask the other environment how far it is");
      return false;
    }
  }

  get launch(): Launch | null {
    const { testnet, mainnet, peer } = this;
    return launchOf(this.context.env.APP_COMMIT, { testnet, mainnet, peer });
  }

  /** What the checks for mainnet can use from this launch itself. */
  seen(): Seen {
    const { testnet, mainnet, peer } = this;
    const noteOf = (id: string) => {
      const note = testnet?.machine.detailOf(id).note;
      return testnet?.machine.stateOf(id) === "done" ? (note ?? "Done") : null;
    };
    const own = mainnet?.machine.detailOf("M1").items as GateItem[] | undefined;
    const other = peer && { commit: peer.commit, items: peer.gate.items };
    return {
      testnet: noteOf("T5") && noteOf("T6"),
      watch: noteOf("T7"),
      production: mainnet ? { commit: this.context.env.APP_COMMIT, items: own ?? [] } : other,
    };
  }

  private async runSuite(name: string): Promise<readonly string[]> {
    const { summary } = await recorded(this.context, "acceptance", () => acceptance(this.context, [name]));
    const cases = summary[name] as readonly { readonly id: string; readonly passed: boolean }[];
    if (cases.length === 0) return ["none of them ran"];
    return cases.filter(({ passed }) => !passed).map(({ id }) => id);
  }

  /** Writes down what the launch page shows. One write at a time, so that the newest state always comes last. */
  private write(): Promise<void> {
    const { database, log } = this.context;
    this.writing = this.writing.then(async () => {
      try {
        const { launch } = this;
        if (!launch) return;
        const value = launchSchema.parse(launch);
        await database.db
          .insert(settings)
          .values({ key: LAUNCH_KEY, value })
          .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
      } catch (err) {
        // The steps themselves are kept, and the next change writes this again.
        log.warn({ err }, "couldn't write down how far the launch is");
      }
    });
    return this.writing;
  }
}
