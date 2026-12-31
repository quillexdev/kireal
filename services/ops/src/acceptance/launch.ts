import { lockSchema, pageOf } from "@kireal/api/schemas";
import { launchSteps, opsRuns, settings } from "@kireal/db";
import type { Address } from "@kireal/engine";
import { type Launch, launchSchema } from "@kireal/service-shared/launch";
import { sleep } from "@kireal/service-shared/shutdown";
import type { Page } from "@playwright/test";
import { and, eq, gte, inArray } from "drizzle-orm";
import { type Address as AnyAddress, getContractAddress, parseEther } from "viem";
import { z } from "zod";
import { canaryIsLocked, canaryWallet } from "../autopilot/canary.ts";
import { type Evidence, type GateItem, storeEvidence } from "../autopilot/gate.ts";
import type { Detail, StepView } from "../autopilot/steps.ts";
import { rehearsalReset } from "../commands/rehearsal-reset.ts";
import type { OpsContext } from "../context.ts";
import { privateChain } from "../lib/anvil.ts";
import { Api } from "../lib/api.ts";
import { withFaults } from "../lib/faults.ts";
import { hasCode, infraState } from "../lib/infra-state.ts";
import { locksBy } from "../lib/own-locks.ts";
import { Pilot } from "./pilot.ts";
import { ensure, equal, type Suite } from "./suite.ts";
import { stageOf } from "./web/ops.ts";
import { Site, says, textOf, until } from "./web/site.ts";

/** The owner needs some time to read the page. For that long, the autopilot has to wait without doing anything. */
const OWNER_SECONDS = 60;
/** How long everything may take up to the end of the watch, and after it. All suites run in between. */
const TESTNET_MINUTES = 150;
const MAINNET_MINUTES = 90;
const LOOK_MS = 250;

/** The checks that only somebody outside the launch can answer for, in the order of the launch page. */
const PROVED = ["rehearsal", "live", "contracts", "review", "backup"] as const satisfies readonly GateItem["id"][];
const NOT_LIVE = "Locks aren't live on this network yet.";
/** docs/06 section 5. */
const JOBS = ["lock-audit", "recompute-audit", "backup", "restore-test", "index-check"];

interface StepRow {
  readonly id: string;
  readonly state: StepView["state"];
  readonly detail: Detail;
}
/** How far the steps are at one moment. */
class Progress {
  constructor(readonly rows: readonly StepRow[]) {}
  isDone(...ids: readonly string[]): boolean {
    return ids.every((id) => this.stateOf(id) === "done");
  }
  stateOf(id: string): StepView["state"] {
    return this.rows.find((row) => row.id === id)?.state ?? "pending";
  }
  /** The checks that a step has made, and whether they passed. */
  checksOf(id: string): readonly GateItem[] {
    return (this.rows.find((row) => row.id === id)?.detail.items as GateItem[] | undefined) ?? [];
  }
}

/**
 * docs/12 section 1: the whole launch, from an empty chain and an empty wallet to open locks. The autopilot runs as it
 * does in its own container. This suite does what the owner will do: it reads the launch page and sends what the page
 * asks for. With `interrupted`, it also kills the autopilot once in the middle of every step (F9). Each part is a case,
 * and `prefix` starts their IDs.
 */
export async function launchSuite(
  t: Suite,
  context: OpsContext,
  { interrupted = false, prefix = "Y" } = {},
): Promise<void> {
  const { client, database, env, life, log, wallets } = context;
  const { db } = database;
  if (!wallets.testInfra) throw new Error("There is no TestInfra wallet here");
  const infra = wallets.testInfra.account.address;
  // With its checksum, as the owner should see it.
  const treasury = wallets.treasury.account.address;
  const anvil = await privateChain(context);
  const api = new Api(context);
  const pilot = new Pilot();
  life.onExit("the autopilot's process", () => pilot.end("SIGTERM"));

  const launch = () => api.get("/v1/launch", launchSchema);
  const nonceOf = (address: AnyAddress) => client.getTransactionCount({ address });
  const readSteps = async () => (await db.select().from(launchSteps)) as unknown as StepRow[];
  const noteOf = async (id: string) => String((await readSteps()).find((row) => row.id === id)?.detail.note);

  /** When a step is in the middle of something, so that being killed there says the most. */
  const middles: Readonly<Record<string, (detail: Detail, seconds: number) => boolean | Promise<boolean>>> = {
    T1: () => true,
    // One or two of the three contracts exist.
    T2: async () => [1, 2].includes(await nonceOf(treasury)),
    T3: () => true,
    T4: async () => (await nonceOf(infra)) >= 4,
    // T5 isn't here: without a block explorer it has nothing to do, and so there is nothing to interrupt.
    T6: (_, seconds) => seconds > 20,
    T7: ({ audits }) => Number(audits ?? 0) >= 3,
    T8: () => true,
    // There are so few pools on the private chain that all of these reports are done within three seconds.
    M1: ({ note }, seconds) => /^Making reports/.test(note ?? "") && seconds > 1,
    M2: () => true,
    M3: () => true,
    M4: () => canaryIsLocked(context),
    M5: (_, seconds) => seconds > 10,
  };
  const left = new Set(interrupted ? Object.keys(middles) : []);
  /** Since when a step has been saying what it's doing. */
  const since = new Map<string, number>();
  const interrupt = async (rows: readonly StepRow[]): Promise<void> => {
    for (const { id, state, detail } of rows) {
      if (state !== "running" && state !== "waiting") continue;
      const what = `${id} ${detail.note}`;
      const start = since.get(what) ?? Date.now();
      since.set(what, start);
      if (!left.has(id) || !(await middles[id]?.(detail, (Date.now() - start) / 1_000))) continue;
      await pilot.end("SIGKILL");
      left.delete(id);
      since.clear();
      log.info({ step: id, note: detail.note, left: [...left] }, "killed the autopilot in the middle of a step");
      return pilot.start();
    }
  };
  /** Waits until the steps are as `isThere` wants them. */
  const untilSteps = async (what: string, minutes: number, isThere: (progress: Progress) => boolean) => {
    const end = Date.now() + minutes * 60_000;
    for (;;) {
      life.signal.throwIfAborted();
      const rows = await readSteps();
      const stuck = rows.find(({ state }) => state === "needs_agent");
      ensure(!stuck, `Step ${stuck?.id} needs an agent: ${stuck?.detail.note}`);
      if (isThere(new Progress(rows))) return;
      ensure(Date.now() < end, `${what} didn't happen within ${minutes} minutes`);
      if (!pilot.isRunning) throw new Error(`The autopilot has ended by itself: ${await pilot.ending()}`);
      await interrupt(rows);
      await sleep(LOOK_MS, life.signal);
    }
  };
  /** Some steps are over in no time. With slow nodes, this suite can still see them. */
  const slowly = <T>(run: () => Promise<T>): Promise<T> => {
    const slow = { delayMs: 400 };
    return interrupted ? withFaults(context, { a: slow, spare: slow }, run) : run();
  };

  /** Opens a page as somebody who has never heard of Kireal. */
  const visit = async <T>(name: string, run: (site: Site, page: Page) => Promise<T>): Promise<T> => {
    const site = await Site.open({ ...stageOf(context), pictures: `${env.DATA_DIR}/launch` });
    try {
      return await site.visit({ name }, (page) => run(site, page));
    } finally {
      await site.close();
    }
  };
  /** What the launch page asks the owner for. */
  const askedFor = (network: "testnet" | "mainnet") =>
    visit(`launch-${network}`, async (site, page) => {
      await site.open(page, "/launch");
      await says(page, network === "testnet" ? "Testnet address" : "Mainnet address", 60);
      await site.picture(page, `asks-for-${network}`);
      const title = await textOf(page.getByRole("heading", { level: 1 }));
      const [, amount] = /\b[Ss]end(?:ing)? ([\d.]+) (?:testnet )?ETH\b/.exec(title) ?? [];
      ensure(amount !== undefined, `The page asks for nothing: "${title}"`);
      const [address] = /0x[0-9a-fA-F]{40}/.exec(await textOf(page.locator("main"))) ?? [];
      // Derived from the key in this container, and not from anything that the page could know.
      equal(address, treasury, "the address on the page");
      return { title, wei: parseEther(amount) };
    });
  const locksPage = (name: string, look: (page: Page) => Promise<void>) =>
    visit(name, async (site, page) => {
      await site.open(page, "/locks/new");
      await look(page);
    });

  let failed: string | null = null;
  /** One part of the launch. Every part needs the ones before it. */
  const part = (id: string, title: string, run: () => Promise<string>) =>
    t.test(prefix + id, title, async () => {
      ensure(failed === null, `This needs part ${failed}, which has failed`);
      failed = id;
      const seen = await run();
      failed = null;
      return seen;
    });

  const started = new Date();
  try {
    await part("1", "with an empty wallet, the launch page says what to send, and nothing happens", async () => {
      const { passed } = await rehearsalReset(context, []);
      ensure(passed, "The wallet isn't empty");
      // The reset keeps the records of all commands. With those, a job that runs once a day could wait until tomorrow,
      // and the check of the index would go on where it was on the chain before this one.
      await db.delete(opsRuns).where(inArray(opsRuns.command, JOBS));
      pilot.start();
      const begin = Date.now();
      const news = await until(
        "The autopilot's first news",
        async () => {
          const { testnet } = await launch().catch(() => ({ testnet: null }));
          return testnet?.state === "waiting_for_funds" && testnet.requiredWei !== null && launch();
        },
        180,
      );
      equal([news.testnet.address, news.testnet.balanceWei], [treasury, "0"], "who needs funds, and what is there");
      saysNothingAboutMainnet(news);
      const { title, wei } = await askedFor("testnet");
      const needed = BigInt(news.testnet.requiredWei ?? 0);
      ensure(needed > 0n && wei >= needed, `The page asks for ${wei} wei, and ${needed} are needed`);
      await untilSteps("The first interruption", 5, () => !left.has("T1"));
      await sleep(Math.max(0, begin + OWNER_SECONDS * 1_000 - Date.now()), life.signal);
      equal([await nonceOf(treasury), await client.getBalance({ address: treasury })], [0, 0n], "before the payment");
      await anvil.pay(treasury, wei);
      return title;
    });

    await part("2", "the test network: contracts, copies of Uniswap, every suite, and a day of watching", async () => {
      await slowly(() => untilSteps("The check of the contracts", 20, (steps) => steps.isDone("T3")));
      await untilSteps("The end of the watch", TESTNET_MINUTES, (steps) => steps.isDone("T7"));
      return noteOf("T7");
    });

    await part("3", "nobody is asked for real funds before everything is proved", async () => {
      // Everything that the launch can check itself has passed, and only the evidence is missing.
      const isOnlyUnproved = (steps: Progress) => {
        const open = steps.checksOf("T8").filter(({ passed }) => !passed);
        const isLive = steps.checksOf("M1").some(({ id, passed }) => id === "live" && passed);
        return isLive && steps.checksOf("T8").length > 0 && open.map(({ id }) => id).join() === PROVED.join();
      };
      await untilSteps("The end of all other checks", 45, (steps) => {
        return isOnlyUnproved(steps) && !left.has("T8") && !left.has("M1");
      });
      saysNothingAboutMainnet(await launch());
      await visit("launch-checks", async (site, page) => {
        await site.open(page, "/launch");
        await says(page, `${PROVED.length} checks didn't pass.`, 60);
        await site.picture(page, "checks");
      });

      // On mainnet the wallet starts empty and the locks are closed.
      await anvil.control("anvil_setBalance", [treasury, "0x0"]);
      await db
        .insert(settings)
        .values({ key: "locks_open", value: false })
        .onConflictDoUpdate({ target: settings.key, set: { value: false, updatedAt: new Date() } });
      await storeEvidence(context, trialEvidence(env.APP_COMMIT));
      await untilSteps(
        "The question for real funds",
        10,
        (steps) => steps.stateOf("M2") === "waiting" && !left.has("M2"),
      );
      const news = await launch();
      equal([news.gate.passed, news.mainnet.state], [true, "waiting_for_funds"], "after the last check");
      const needed = BigInt(news.mainnet.requiredWei ?? 0n);
      const { title, wei } = await askedFor("mainnet");
      ensure(needed > 0n && wei >= needed, `The page asks for ${wei} wei, and ${needed} are needed`);
      await locksPage("locks-closed", (page) => says(page, NOT_LIVE, 60));
      equal(await client.getBalance({ address: treasury }), 0n, "the balance before the payment");
      await anvil.pay(treasury, wei);
      return title;
    });

    await part("4", "real funds: the canary goes first, and then the locks open for everybody", async () => {
      await slowly(() => untilSteps("The check of the contracts", 20, (steps) => steps.isDone("M3")));
      await untilSteps("The end of the launch", MAINNET_MINUTES, (steps) => steps.isDone("M5"));
      const { mainnet } = await launch();
      equal(mainnet.state, "done", "the state of the launch");
      await locksPage("locks-open", async (page) => {
        await page.getByLabel("Token address", { exact: true }).waitFor();
        ensure(!(await textOf(page.locator("main"))).includes(NOT_LIVE), "The page still says that locks are closed");
      });
      const canary = canaryWallet(context);
      const { weth } = context.chain.uniswap;
      const own = (await locksBy(context, [canary])).filter(({ token }) => token === weth);
      ensure(own.length > 0 && own.every(({ released, total }) => released === total), "A canary hasn't been paid out");
      const listed = await api.get(`/v1/locks?token=${weth}`, pageOf(lockSchema));
      equal(listed.items.length, 0, "locks of the canary in public lists");
      return noteOf("M4");
    });

    await part("5", "no contract exists twice, and the regular jobs have run", async () => {
      equal([...left], [], "steps that were never interrupted");
      const createdBy = async (from: AnyAddress) => {
        const found: number[] = [];
        const end = await nonceOf(from);
        for (let nonce = 0; nonce < end; nonce++) {
          if (await hasCode(client, lower(getContractAddress({ from, nonce: BigInt(nonce) })))) found.push(nonce);
        }
        return found;
      };
      equal(await createdBy(treasury), [0, 1, 2], "transactions of the Treasury that created a contract");
      const { steps, missing } = await infraState(context);
      const wanted = steps.flatMap(({ nonce }) => (nonce === null ? [] : [nonce]));
      equal([missing.length, await createdBy(infra)], [0, wanted], "the copies of Uniswap's contracts");

      const runs = await db
        .select({ command: opsRuns.command, summary: opsRuns.summary })
        .from(opsRuns)
        .where(and(gte(opsRuns.startedAt, started), eq(opsRuns.passed, true)));
      equal(
        JOBS.filter((job) => !runs.some(({ command }) => command === job)),
        [],
        "jobs that haven't passed yet",
      );
      const suites = runs.filter(({ command }) => command === "acceptance").flatMap(({ summary }) => casesIn(summary));
      const seen = `${suites.join(", ")}. The Treasury sent ${await nonceOf(treasury)} transactions`;
      if (!interrupted) return seen;
      const kills = `The autopilot was killed once in the middle of ${Object.keys(middles).join(", ")}`;
      return `${seen}. ${kills}. T5 needs a block explorer. There is none here, so it had nothing to interrupt`;
    });
  } finally {
    const ending = await pilot.end("SIGTERM");
    await part("6", "the autopilot puts everything away when its container stops", async () => {
      equal(ending, "code 0", "how it ended");
      return ending;
    });
  }
}

const lower = (address: string) => address.toLowerCase() as Address;

function saysNothingAboutMainnet({ gate, mainnet }: Launch): void {
  const { state, address, requiredWei } = mainnet;
  equal([gate.passed, state, address, requiredWei], [false, "locked", null, null], "what is public about mainnet");
}

/** The real evidence comes from this rehearsal and from the other steps of docs/15. Here only the launch is tried. */
const trialEvidence = (commit: string): Evidence => ({
  commit,
  items: Object.fromEntries(
    PROVED.map((id) => [id, { passed: true, detail: "Only for a rehearsal of the launch" }]),
  ) as Evidence["items"],
});

/** What a run of suites has passed, such as "reports 17 of 17". */
function casesIn(summary: unknown): string[] {
  const suites = z.record(z.string(), z.array(z.object({ passed: z.boolean() }))).safeParse(summary);
  if (!suites.success) return [];
  return Object.entries(suites.data).map(
    ([name, cases]) => `${name} ${cases.filter(({ passed }) => passed).length} of ${cases.length}`,
  );
}
