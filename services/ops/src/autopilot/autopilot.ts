import { settings } from "@kireal/db";
import type { Address } from "@kireal/engine";
import { LAUNCH_KEY, type Launch, launchSchema } from "@kireal/service-shared/launch";
import { sleep } from "@kireal/service-shared/shutdown";
import { eq } from "drizzle-orm";
import { acceptance } from "../commands/acceptance.ts";
import { type OpsContext, recorded } from "../context.ts";
import { type Funds, mainnetFunds, testnetFunds } from "./funds.ts";
import type { GateItem, Seen } from "./gate.ts";
import { type Half, launchOf } from "./launch.ts";
import { mainnetSteps } from "./mainnet.ts";
import { readPeer } from "./peer.ts";
import { Machine } from "./steps.ts";
import { type StepTools, testnetSteps } from "./testnet.ts";

/** How often staging and production ask each other how far they are. */
const EXCHANGE_MS = 30_000;
/** How long to wait for the first answer. The other environment may not run yet. */
const FIRST_ANSWER_MS = 120_000;
/** How often it's asked during that time. */
const ASK_AGAIN_MS = 10_000;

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
  /** What the other environment has said last to this process. */
  private peer: Launch | null = null;
  /** What was written down before this process began, about both halves. */
  private before: Launch | null = null;
  /** Nothing is written before the steps and the funds have been read, because it would look as if there were none. */
  private canWrite = false;
  private writing: Promise<void> = Promise.resolve();

  constructor(
    private readonly context: OpsContext,
    private readonly firstAnswerMs = FIRST_ANSWER_MS,
  ) {
    const { alarms, env, wallets, log } = context;
    const address = wallets.treasury.account.address.toLowerCase() as Address;
    const common = { alarms, db: context.database.db, log, life: context.life, commit: env.APP_COMMIT };
    const machineTools = { ...common, treasury: address, changed: () => this.write() };
    /** `first` is the step that waits for the funds, and `stage` is what the suites get. */
    const toolsFor = (funds: Funds, half: () => RunningHalf | null, first: string, stage = context): StepTools => ({
      funds,
      runSuite: (name) => this.runSuite(name, stage),
      askForFunds: async () => half()?.machine.again(first),
    });

    if (env.APP_ENV === "production") this.testnet = null;
    else {
      const funds = testnetFunds(context, () => this.testnet?.machine.stateOf("T6") === "done");
      const tools = { ...toolsFor(funds, () => this.testnet, "T1"), seen: () => this.seen() };
      this.testnet = { address, funds, machine: new Machine(testnetSteps(context, tools), machineTools) };
    }
    if (env.APP_ENV === "staging") this.mainnet = null;
    else {
      const funds = mainnetFunds(context);
      // Without test wallets, suites only read. On mainnet there are none. The rehearsal does the same as production
      // does, and the funds of this half are only for the contracts and the canary.
      const reader = { ...context, wallets: { ...wallets, tests: [] } };
      const tools = toolsFor(funds, () => this.mainnet, "M2", reader);
      this.mainnet = { address, funds, machine: new Machine(mainnetSteps(context, tools), machineTools) };
    }
  }

  /** Runs until every step of this environment is done. A step that needs an agent waits for one. */
  async run(): Promise<void> {
    const { testnet, mainnet } = this;
    await this.load();
    // A new version changes nothing about a launch that is over. Production may be away now, but it has said so before.
    if ((mainnet?.machine.stateOf("M5") ?? this.other?.mainnet.state) !== "done") {
      await testnet?.machine.renew();
      await mainnet?.machine.renew();
    }
    await Promise.all([testnet?.funds.refresh(), mainnet?.funds.refresh()]);
    this.canWrite = true;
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
    const { db } = this.context.database;
    const [row] = await db.select().from(settings).where(eq(settings.key, LAUNCH_KEY));
    this.before = launchSchema.safeParse(row?.value).data ?? null;
    if (this.testnet && this.mainnet) return;
    const { signal } = this.context.life;
    for (let waited = 0; !(await this.askPeer()) && waited < this.firstAnswerMs; waited += ASK_AGAIN_MS) {
      await sleep(ASK_AGAIN_MS, signal);
      signal.throwIfAborted();
    }
  }

  /** What is known about the half that runs elsewhere. Until its first answer, that's what it said to an earlier process. */
  private get other(): Launch | null {
    return this.peer ?? this.before;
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
    const { testnet, mainnet, other, before } = this;
    return launchOf(this.context.env.APP_COMMIT, { testnet, mainnet, peer: other, before });
  }

  /** What the checks for mainnet can use from this launch itself. */
  seen(): Seen {
    const { testnet, mainnet, peer } = this;
    const version = this.context.env.APP_COMMIT;
    // What an older version has done says nothing about this one.
    const noteOf = (id: string) => {
      const { commit, note } = testnet?.machine.detailOf(id) ?? {};
      return testnet?.machine.stateOf(id) === "done" && commit === version ? (note ?? "Done") : null;
    };
    const own = mainnet?.machine.detailOf("M1").items as GateItem[] | undefined;
    // Only what production says now. What it said to an earlier process isn't a check.
    const other = peer && { commit: peer.commit, items: peer.gate.items };
    const suites = noteOf("T6");
    // The sources can take days, and they say nothing about whether the contracts work.
    const sources = testnet?.machine.stateOf("T5") === "done" ? "" : ". The sources aren't confirmed yet";
    return {
      testnet: suites && suites + sources,
      watch: noteOf("T7"),
      production: mainnet ? { commit: version, items: own ?? [] } : other,
    };
  }

  private async runSuite(name: string, stage: OpsContext): Promise<readonly string[]> {
    const args = [name];
    const { summary } = await recorded(stage, "acceptance", () => acceptance(stage, args), args);
    const cases = summary[name] as readonly { readonly id: string; readonly passed: boolean }[];
    if (cases.length === 0) return ["none of them ran"];
    return cases.filter(({ passed }) => !passed).map(({ id }) => id);
  }

  /** Writes down what the launch page shows. One write at a time, so that the newest state always comes last. */
  private write(): Promise<void> {
    if (!this.canWrite) return Promise.resolve();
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
