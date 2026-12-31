import { lockDetail } from "@kireal/api/schemas";
import { erc20Abi } from "@kireal/chain";
import type { Address } from "@kireal/engine";
import { locksAbi } from "@kireal/engine/abi";
import type { Locator, Page } from "@playwright/test";
import { bytesToHex, getAddress, zeroAddress } from "viem";
import { createLocks, lockEventsIn, readLock, releaseLock, type Schedule } from "../../lib/locks.ts";
import { approve, balanceOf } from "../../lib/test-tokens.ts";
import type { Wallet } from "../../lib/wallets.ts";
import { ensure, equal } from "../suite.ts";
import { CONNECT, connect, emptyWallet, troubleWith } from "./anchor.ts";
import {
  amountText,
  exactText,
  type LockTerms,
  lockAnswer,
  momentText,
  ratioText,
  shortHex,
  type Unit,
  vestedOf,
} from "./expected.ts";
import { type Cell, read, type Site, says, settle, textOf, until } from "./site.ts";
import type { Playground, Stage } from "./stage.ts";
import { TestWallet } from "./wallet.ts";

const HOUR = 3_600n;
const DAY = 24n * HOUR;
const HISTORY = "History of this lock";
const TRANSFER = "Transfer to another address";
const TAKE_BACK = "Take back the offer";
/**
 * Locks that still lie ahead start after this time. On a public network, the audits release whatever has vested of the
 * suite's own locks, and each release costs gas.
 */
export const LATER = 100n * DAY;
const lower = (address: string) => address.toLowerCase() as Address;
/** An address that nobody has used before, and that nobody has a key for. */
export const newAddress = (): Address => bytesToHex(crypto.getRandomValues(new Uint8Array(20)));

/** The same address with one letter of its checksum in the other case. */
export function withTypo(address: Address): string {
  const at = address.slice(2).search(/[a-f]/i) + 2;
  const letter = address[at] ?? "";
  const other = letter === letter.toLowerCase() ? letter.toUpperCase() : letter.toLowerCase();
  return address.slice(0, at) + other + address.slice(at + 1);
}

/** A locked token, as the pages about locks show it. */
export interface LockedToken extends Unit {
  readonly address: Address;
  readonly name: string;
}
export async function aboutToken(client: Stage["client"], address: Address): Promise<LockedToken> {
  const about = { address, abi: erc20Abi } as const;
  const [symbol, name, decimals] = await Promise.all([
    client.readContract({ ...about, functionName: "symbol" }),
    client.readContract({ ...about, functionName: "name" }),
    client.readContract({ ...about, functionName: "decimals" }),
  ]);
  return { address, symbol, name, decimals };
}

/** Locks that a case has made for itself. */
export interface NewLocks {
  readonly token: LockedToken;
  readonly ids: readonly bigint[];
  /** The block that they were created in. */
  readonly block: bigint;
}

/** Makes locks for a token without pools, and waits until the API knows them. */
export async function makeLocks(
  { api, client, contracts }: Stage,
  play: Playground,
  maker: Wallet,
  schedules: readonly Schedule[],
): Promise<NewLocks> {
  const total = schedules.reduce((sum, { amount }) => sum + amount, 0n);
  const token = await play.mint(maker, maker.account.address, total);
  await approve(client, maker, token, contracts.locks, total);
  const { ids, receipt } = await createLocks(client, maker, contracts.locks, token, schedules);
  const last = `/v1/locks/${ids.at(-1)}`;
  await until("The new locks in the API", async () => (await api.fetch(last)).ok, 60, 0.3);
  return { token: await aboutToken(client, token), ids, block: receipt.blockNumber };
}

/** What happened to a lock, from the contract's events, as the page has to say it. The newest comes first. */
async function historyOf({ client, contracts }: Stage, id: bigint, unit: Unit, fromBlock: bigint) {
  const about = { address: contracts.locks, abi: locksAbi, args: { lockId: id }, fromBlock, strict: true } as const;
  const [created, released, offered, accepted] = await Promise.all([
    client.getContractEvents({ ...about, eventName: "LockCreated" }),
    client.getContractEvents({ ...about, eventName: "LockReleased" }),
    client.getContractEvents({ ...about, eventName: "BeneficiaryTransferStarted" }),
    client.getContractEvents({ ...about, eventName: "BeneficiaryTransferred" }),
  ]);
  const events = [
    ...created.map((log) => ({
      log,
      text: `Created for ${shortHex(lower(log.args.beneficiary))}`,
      sum: log.args.total,
    })),
    ...released.map((log) => ({
      log,
      text: `Released to ${shortHex(lower(log.args.beneficiary))}`,
      sum: log.args.amount,
    })),
    ...offered.map((log) => ({
      log,
      text: log.args.to === zeroAddress ? "Offer taken back" : `Offered to ${shortHex(lower(log.args.to))}`,
      sum: null,
    })),
    ...accepted.map((log) => ({ log, text: `Accepted by ${shortHex(lower(log.args.to))}`, sum: null })),
  ].toSorted((a, b) => Number(b.log.blockNumber - a.log.blockNumber) || b.log.logIndex - a.log.logIndex);
  return Promise.all(
    events.map(async ({ log, text, sum }) => {
      const { timestamp } = await client.getBlock({ blockNumber: log.blockNumber });
      return {
        text,
        amount: sum === null ? [""] : [amountText(sum, unit), exactText(sum, unit)],
        time: momentText(Number(timestamp)),
        hash: log.transactionHash,
      };
    }),
  );
}

/** What the page of a lock shows. */
export interface LockShown {
  /** The time on the page. Everything on it was compared with the contract for this second. */
  readonly time: bigint;
  readonly lock: LockTerms & { readonly beneficiary: Address };
  /** What can be released. */
  readonly ready: bigint;
  readonly answer: string;
}

/**
 * Compares everything on the page of a lock with the contract, down to the smallest unit. The page counts the seconds by
 * itself, so this first finds the second that its amounts belong to. The index can be a few seconds behind a
 * transaction, so a difference may take some time to go away.
 */
export async function showsLock(
  { stage }: Site,
  page: Page,
  id: bigint,
  { token, block }: Omit<NewLocks, "ids">,
): Promise<LockShown> {
  const { client, contracts } = stage;
  const about = { address: contracts.locks, abi: locksAbi } as const;
  const compare = async (): Promise<LockShown> => {
    const [onChain, pending, history, { timestamp: now }] = await Promise.all([
      readLock(client, contracts.locks, id),
      client.readContract({ ...about, functionName: "pendingBeneficiary", args: [id] }),
      historyOf(stage, id, token, block),
      client.getBlock({ blockTag: "latest" }),
    ]);
    const lock = { ...onChain, beneficiary: lower(onChain.beneficiary) };
    const { text, facts, tables } = await read(page.locator("main"));
    const title = `Lock ${id} ${token.symbol} ${token.name}`;
    ensure(text.startsWith(`${title} `), `The page of "${title}" starts with "${text.slice(0, 80)}"`);

    const shown = facts.get("Vested")?.exact[0];
    const around = Array.from({ length: 181 }, (_, i) => now + (i % 2 === 0 ? 1n : -1n) * BigInt(Math.ceil(i / 2)));
    const time = around.find((second) => exactText(vestedOf(lock, second), token) === shown);
    ensure(time !== undefined, `At ${now}, the page of lock ${id} says that ${shown} have vested`);
    const vested = vestedOf(lock, time);
    const due = await client.readContract({ ...about, functionName: "vestedAt", args: [id, time] });
    ensure(vested === due || vested === lock.released, `KirealLocks says that ${due} units have vested at ${time}`);

    const ready = vested - lock.released;
    const answer = lockAnswer(lock, time, token);
    const canRelease = time >= lock.cliff && lock.released < lock.total;
    const words = canRelease
      ? `${amountText(ready, token)} can be released now. Anyone can send this. The tokens go to ${shortHex(lock.beneficiary)}.`
      : "";
    ensure(
      text.includes(`${answer} ${words}`.trim()),
      `The page doesn't say "${answer} ${words}" but "${text.slice(0, 400)}"`,
    );
    equal(text.includes("can be released now"), canRelease, "whether something can be released");

    const amount = (value: bigint, hint: string) => ({
      text: `${amountText(value, token)} ${hint}`,
      exact: [exactText(value, token)],
    });
    const address = (value: string) => ({ exact: [lower(value)] });
    const end = lock.start + lock.duration;
    const wanted: Readonly<Record<string, Partial<Cell>>> = {
      Vested: amount(vested, `${ratioText(vested, lock.total)}, freed by the schedule`),
      Released: amount(lock.released, "sent to the beneficiary"),
      "Still locked": amount(lock.total - vested, "not vested yet"),
      Start: { text: momentText(Number(lock.start)) },
      Cliff: { text: lock.cliff > lock.start ? momentText(Number(lock.cliff)) : "None" },
      End: { text: momentText(Number(end)) },
      Beneficiary: address(lock.beneficiary),
      ...(pending !== zeroAddress && { "Offered to": address(pending) }),
      "Created by": address(lock.creator),
      Created: { text: history.at(-1)?.time ?? "" },
      Transferable: { text: lock.transferable ? "Yes, the beneficiary can offer it to another address" : "No" },
      Token: { href: `/t/${token.address}` },
    };
    equal([...facts.keys()], Object.keys(wanted), "what the page has facts about");
    for (const [name, want] of Object.entries(wanted)) {
      const fact = facts.get(name);
      const same = Object.fromEntries(Object.keys(want).map((key) => [key, fact?.[key as keyof Cell]]));
      equal(same, want, `the fact "${name}"`);
    }
    equal(
      (tables.get(HISTORY) ?? []).map(([event, sum, at, tx]) => ({
        text: event?.text,
        amount: [sum?.text, ...(sum?.exact ?? [])],
        time: at?.text,
        hash: tx?.exact[0],
      })),
      history,
      "the history",
    );
    return { time, lock, ready, answer };
  };

  let problem: unknown;
  const attempt = async () => {
    try {
      return await compare();
    } catch (error) {
      problem = error;
      return null;
    }
  };
  return until(`The page of lock ${id} with what the contract says`, attempt, 30, 0.3).catch((error) => {
    throw problem ?? error;
  });
}

/** Opens the page of a lock and compares everything on it. */
async function openLock(site: Site, page: Page, id: bigint, locks: NewLocks): Promise<LockShown> {
  await site.open(page, `/locks/${id}`);
  await settle(page);
  return showsLock(site, page, id, locks);
}
/** The button that had the focus is gone, and the focus has to go somewhere. */
export const focusIsOnTitle = (page: Page) =>
  until("The focus on the title", () => page.evaluate(() => document.activeElement?.tagName === "H1"), 5);
const connectButton = (page: Page) => page.locator("main").getByRole("button", { name: "Connect wallet" });

/** W8. One lock in each phase of its life. Every page says what the contract says for the same second. */
export async function lockPhases(site: Site, play: Playground): Promise<string> {
  const { stage } = site;
  const { client, contracts } = stage;
  return play.withWallet(async (maker) => {
    const { timestamp: now } = await client.getBlock({ blockTag: "latest" });
    const plan = (amount: bigint, start: bigint, cliff: bigint, duration: bigint, transferable = false): Schedule => ({
      beneficiary: newAddress(),
      amount,
      start,
      cliff,
      duration,
      transferable,
    });
    const past = now - HOUR;
    const phases = [
      ["before a cliff that frees everything", plan(10n ** 18n, now, now + LATER, LATER, true)],
      ["before a start without a cliff", plan(3n * 10n ** 18n + 1n, now + LATER, now + LATER, 300n * DAY)],
      ["before a cliff that frees a part", plan(7n * 10n ** 18n, now - 30n * DAY, now + LATER, 365n * DAY)],
      ["vesting", plan(5n * 10n ** 18n + 3n, past, past, 2n * HOUR)],
      ["vesting, with a release", plan(5n * 10n ** 18n + 7n, past, past, 2n * HOUR)],
      ["ended, and nothing released", plan(2n * 10n ** 18n, now - 3n * HOUR, now - 3n * HOUR, HOUR)],
      ["ended, and everything released", plan(2n * 10n ** 18n + 1n, now - 3n * HOUR, now - 3n * HOUR, HOUR)],
      // Ends in a minute. By then a part of it has been released.
      ["ended, and a part released", plan(10n ** 18n + 9n, past + 60n, past + 60n, HOUR)],
    ] as const;
    const locks = await makeLocks(
      stage,
      play,
      maker,
      phases.map(([, schedule]) => schedule),
    );
    // The one that ends soon goes first.
    const released = [7, 4, 6].map((index) => locks.ids[index] as bigint);
    for (const id of released) await releaseLock(client, maker, contracts.locks, id);
    await until(
      "The releases in the API",
      async () => {
        const shown = await Promise.all(released.map((id) => stage.api.get(`/v1/locks/${id}`, lockDetail)));
        return shown.every(({ eventCount }) => eventCount === 2);
      },
      60,
      0.3,
    );

    const answers: string[] = [];
    const openAll = (indexes: readonly number[]) =>
      site.visit({ name: "W8", signed: true }, async (page) => {
        for (const index of indexes) {
          const [phase = ""] = phases[index] ?? [];
          const { answer, time, lock } = await openLock(site, page, locks.ids[index] as bigint, locks);
          const isUseful = time >= lock.cliff && lock.released < lock.total;
          equal(await connectButton(page).count(), isUseful ? 1 : 0, `buttons for a wallet, ${phase}`);
          answers.push(`${phase}: "${answer}"`);
        }
      });
    const last = phases.length - 1;
    await openAll([...phases.keys()].slice(0, last));

    const id = locks.ids[last] as bigint;
    const { released: part, total, start, duration } = await readLock(client, contracts.locks, id);
    ensure(part > 0n && part < total, `${part} of ${total} were released before the end of lock ${id}`);
    const hasEnded = async () => (await client.getBlock({ blockTag: "latest" })).timestamp > start + duration;
    await until(`The end of lock ${id}`, hasEnded, 90, 0.5);
    await openAll([last]);
    return answers.join(" ");
  });
}

/** The newest message that comes up after something was done. */
const toast = (page: Page, text: string) => page.getByRole("status").filter({ hasText: text }).first().waitFor();

/** W8. Somebody who has nothing to do with a lock releases it, and the tokens go to its beneficiary. */
export async function releasesForOthers(site: Site, play: Playground): Promise<string> {
  const { stage } = site;
  const { client, contracts } = stage;
  return play.withWallet(async (maker) => {
    const { timestamp: now } = await client.getBlock({ blockTag: "latest" });
    const [first, second] = [newAddress(), newAddress()];
    const shared = { transferable: false, start: now - HOUR, cliff: now - HOUR };
    const locks = await makeLocks(stage, play, maker, [
      { ...shared, beneficiary: first, amount: 4n * 10n ** 18n + 1n, duration: 2n * HOUR },
      {
        ...shared,
        beneficiary: second,
        amount: 10n ** 18n,
        start: now - 3n * HOUR,
        cliff: now - 3n * HOUR,
        duration: HOUR,
      },
    ]);
    const [running = 0n, ended = 0n] = locks.ids;
    return play.withWallet(async (stranger) => {
      const wallet = new TestWallet(stranger, client);
      const amounts: string[] = [];
      await site.visit({ name: "W8-release", wallet, signed: true }, async (page) => {
        for (const [id, beneficiary] of [
          [running, first],
          [ended, second],
        ] as const) {
          await openLock(site, page, id, locks);
          if (id === running) await connect(page);
          const button = page.locator("main").getByRole("button", { name: /^Release / });
          await button.click();
          await toast(page, "Released ");
          const [event] = lockEventsIn(
            await client.waitForTransactionReceipt({ hash: wallet.sent.at(-1) ?? "0x" }),
            contracts.locks,
            "LockReleased",
          );
          ensure(event !== undefined, `Nothing was released from lock ${id}`);
          const { amount } = event.args;
          await toast(page, `Released ${amountText(amount, locks.token)}.`);
          equal(await balanceOf(client, locks.token.address, beneficiary), amount, "what the beneficiary has got");
          equal(
            [event.args.lockId, lower(event.args.beneficiary)],
            [id, beneficiary],
            "what was released, and to whom",
          );
          const { lock, time } = await showsLock(site, page, id, locks);
          equal(lock.released, amount, "what the page calls released");
          const isOver = time >= lock.start + lock.duration;
          equal(await button.count(), isOver ? 0 : 1, `buttons to release more of lock ${id}`);
          if (isOver) await focusIsOnTitle(page);
          amounts.push(amountText(amount, locks.token));
        }
      });
      equal(wallet.asked, [CONNECT, "eth_sendTransaction", "eth_sendTransaction"], "what the wallet was asked");
      return `${amounts.join(" while it vests, and ")} after the end`;
    });
  });
}

/** Opens the dialog for a new beneficiary, and gives back its field and its button. */
async function chooseAddress(page: Page): Promise<{ dialog: Locator; field: Locator; offer: Locator }> {
  await page.locator("main").getByRole("button", { name: TRANSFER }).click();
  const dialog = page.getByRole("dialog", { name: TRANSFER });
  const offer = dialog.getByRole("button", { name: "Offer this lock" });
  return { dialog, field: dialog.getByRole("textbox", { name: "New address" }), offer };
}

/** W8. The beneficiary offers a lock to somebody, takes that back, and offers it again, until the other one accepts. */
export async function movesLock(site: Site, play: Playground): Promise<string> {
  const { stage } = site;
  const { client, contracts } = stage;
  const pendingOf = async (id: bigint) =>
    lower(
      await client.readContract({
        address: contracts.locks,
        abi: locksAbi,
        functionName: "pendingBeneficiary",
        args: [id],
      }),
    );
  return play.withWallet((maker) =>
    play.withWallet((owner) =>
      play.withWallet(async (next) => {
        const { timestamp: now } = await client.getBlock({ blockTag: "latest" });
        const [mine, theirs] = [new TestWallet(owner, client), new TestWallet(next, client)];
        const [from, to] = [lower(mine.address), lower(theirs.address)];
        const amount = 6n * 10n ** 18n + 5n;
        const start = now + LATER;
        const locks = await makeLocks(stage, play, maker, [
          { beneficiary: from, amount, start, cliff: start, duration: 90n * DAY, transferable: true },
        ]);
        const [id = 0n] = locks.ids;

        await site.visit({ name: "W8-offer", wallet: mine, signed: true }, async (page) => {
          await openLock(site, page, id, locks);
          equal(await connectButton(page).count(), 0, "buttons for a wallet that isn't the beneficiary's");
          await connect(page, "banner");
          const { dialog, field, offer } = await chooseAddress(page);
          const whole = getAddress(to);
          for (const [address, problem] of [
            ["0x1234", "Enter the whole address. It starts with 0x and has 42 characters."],
            [withTypo(whole), "This address has a typo. Copy it again."],
            [from, "This lock already belongs to this address."],
            [zeroAddress, "Nobody could ever accept a lock at this address."],
            [contracts.locks, "Nobody could ever accept a lock at this address."],
            [locks.token.address, "Nobody could ever accept a lock at this address."],
          ] as const) {
            await field.fill(address);
            await offer.click();
            const problemId = await field.getAttribute("aria-describedby");
            equal(await textOf(dialog.locator(`[id="${problemId}"]`)), problem, `the remark about ${address}`);
          }
          equal(mine.asked, [CONNECT], "what the wallet was asked for wrong addresses");

          await field.fill(whole);
          await offer.click();
          await toast(page, `Offered lock ${id} to ${shortHex(to)}.`);
          await dialog.waitFor({ state: "detached" });
          equal(await pendingOf(id), to, "who the lock is offered to, in the contract");
          const main = page.locator("main");
          await says(main, `You offered this lock to ${shortHex(to)}. It stays yours until that address accepts.`);
          await showsLock(site, page, id, locks);

          await main.getByRole("button", { name: TAKE_BACK }).click();
          await toast(page, "Took back the offer.");
          equal(await pendingOf(id), zeroAddress, "who the lock is offered to after that");
          await showsLock(site, page, id, locks);

          const again = await chooseAddress(page);
          await again.field.fill(to);
          await again.offer.click();
          await main.getByRole("button", { name: TAKE_BACK }).waitFor();
          equal(await pendingOf(id), to, "who the lock is offered to in the end");
        });

        return site.visit({ name: "W8-accept", wallet: theirs, signed: true }, async (page) => {
          await until(
            "The second offer in the API",
            async () => (await stage.api.get(`/v1/locks/${id}`, lockDetail)).eventCount === 4,
            60,
            0.3,
          );
          await openLock(site, page, id, locks);
          const main = page.locator("main");
          await says(main, `This lock was offered to ${shortHex(to)}. That wallet can accept it here.`);
          await connect(page);
          const left = amountText(amount, locks.token);
          await says(
            main,
            `This lock was offered to you. If you accept it, everything that isn't released yet goes to you: ${left}.`,
          );
          await main.getByRole("button", { name: "Accept this lock" }).click();
          await toast(page, `Accepted lock ${id}.`);
          const { lock } = await showsLock(site, page, id, locks);
          equal([lock.beneficiary, await pendingOf(id)], [to, zeroAddress], "whose lock it is in the contract");
          await main.getByRole("button", { name: TRANSFER }).waitFor();
          const send = "eth_sendTransaction";
          equal(
            [mine.asked, theirs.asked],
            [
              [CONNECT, send, send, send],
              [CONNECT, send],
            ],
            "what the wallets were asked",
          );
          return `lock ${id} went from ${shortHex(from)} to ${shortHex(to)}, after an offer that was taken back`;
        });
      }),
    ),
  );
}

/** W11, for releasing. */
export async function releaseTrouble(site: Site, play: Playground): Promise<string> {
  const { stage } = site;
  const { client, contracts } = stage;
  return play.withWallet(async (owner) => {
    const { timestamp: now } = await client.getBlock({ blockTag: "latest" });
    const past = now - HOUR;
    const locks = await makeLocks(stage, play, owner, [
      {
        beneficiary: newAddress(),
        amount: 10n ** 18n,
        start: past,
        cliff: past,
        duration: 2n * HOUR,
        transferable: false,
      },
    ]);
    const [id = 0n] = locks.ids;
    return troubleWith(site, owner, emptyWallet(stage, owner.chain), {
      name: "W11-release",
      button: /^Release /,
      open: async (page) => {
        await openLock(site, page, id, locks);
        await connect(page);
        return page.getByRole("main");
      },
      untouched: async () => equal((await readLock(client, contracts.locks, id)).released, 0n, "what was released"),
    });
  });
}
