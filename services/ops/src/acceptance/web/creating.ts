/// <reference lib="dom" />
import { type Address, vested } from "@kireal/engine";
import { formatUnits } from "@kireal/engine/format";
import type { Locator, Page } from "@playwright/test";
import { erc20Abi, getAddress, type TransactionReceipt } from "viem";
import { lockEventsIn, type Schedule } from "../../lib/locks.ts";
import { balanceOf, mint } from "../../lib/test-tokens.ts";
import type { Wallet } from "../../lib/wallets.ts";
import { ensure, equal } from "../suite.ts";
import { CONNECT, connect, DECLINED, emptyWallet, troubleWith } from "./anchor.ts";
import { amountText, count, exactText, momentText, shortHex, type Unit } from "./expected.ts";
import { aboutToken, focusIsOnTitle, LATER, type LockedToken, newAddress, showsLock, withTypo } from "./lock.ts";
import { openTables, read, rowsOf, type Site, says, textOf, until } from "./site.ts";
import type { Playground } from "./stage.ts";
import { section } from "./token.ts";
import { TestWallet } from "./wallet.ts";

const HOUR = 3_600n;
const DAY = 24n * HOUR;
export const NEW_LOCKS = "/locks/new";
const SCHEDULES = "Schedules";
const AGREEMENT = "I understand that nobody can cancel, change or speed up these locks.";
const CREATED = "Locks that you've just created";
/** Schedules in one transaction, outside of mainnet's first weeks. */
const BATCH = 100;

/** A line of the table as somebody writes it: beneficiary, amount, start, cliff, end, transferable. */
export type Cells = readonly [string, string, string, string, string, string];

const iso = (seconds: bigint) => new Date(Number(seconds) * 1_000).toISOString().replace("T", " ");
/** "2027-01-31", and with a time if it isn't midnight. */
export function timeText(seconds: bigint): string {
  if (seconds % DAY === 0n) return iso(seconds).slice(0, 10);
  return iso(seconds).slice(0, seconds % 60n === 0n ? 16 : 19);
}
/** A line of a CSV file. */
export const csvOf = ({ beneficiary, amount, start, cliff, duration, transferable }: Schedule, decimals: number) =>
  [
    beneficiary,
    formatUnits(amount, decimals),
    ...[start, cliff, start + duration].map(timeText),
    transferable ? "yes" : "no",
  ].join(",");
export const CSV_TITLES = "beneficiary,amount,start,cliff,end,transferable";
/** A link that fills in the page for new locks, as the Vesting lab makes one. The token has 18 decimals. */
export function linkFor(token: Address, schedules: readonly Schedule[]): string {
  const file = [CSV_TITLES, ...schedules.map((one) => csvOf(one, 18)), ""].join("\n");
  return `${NEW_LOCKS}#${new URLSearchParams({ token, rows: Buffer.from(file).toString("base64url") })}`;
}
const sumOf = (schedules: readonly Schedule[]) => schedules.reduce((sum, { amount }) => sum + amount, 0n);
const lower = (address: string) => address.toLowerCase() as Address;

export const cell = (page: Page, line: number, name: string) =>
  section(page, SCHEDULES).getByRole("textbox", { name: `Line ${line}, ${name}`, exact: true });

/** What stands in every line of the table of schedules, and what is wrong with it. All of it is read at once. */
export const tableOf = (page: Page): Promise<{ readonly cells: string[]; readonly problem: string | null }[]> =>
  section(page, SCHEDULES).evaluate((part) =>
    [...part.querySelectorAll("ol > li")].map((line) => {
      const fields = [...line.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input, select")];
      // A problem belongs to every field of its line, or nobody hears it.
      const notes = new Set(fields.map((field) => field.getAttribute("aria-describedby")));
      const [note = null] = notes;
      const words = note === null ? null : (document.getElementById(note)?.textContent ?? "");
      return { cells: fields.map(({ value }) => value), problem: notes.size > 1 ? "at some fields only" : words };
    }),
  );
/** Loads a file as everybody does, with the button and the dialog of the browser. */
export async function loadFile(page: Page, name: string, content: string): Promise<void> {
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "Load a CSV file" }).click(),
  ]);
  await chooser.setFiles({ name, mimeType: "text/csv", buffer: Buffer.from(content) });
}

/** The button that goes on, whatever it does next. */
export const nextButton = (page: Page) => section(page, "Create").getByRole("button", { name: /^(Approve|Create) / });
/** Waits until a button is off for this reason, which a screen reader says too. Null means that it's on. */
export async function isOffFor(button: Locator, reason: string | null): Promise<void> {
  let last: string | null = null;
  const why = async () => {
    if ((await button.getAttribute("aria-disabled")) !== "true") return null;
    const id = await button.getAttribute("aria-describedby");
    return id === null ? "" : textOf(button.page().locator(`[id="${id}"]`));
  };
  const isSo = async () => {
    last = await why();
    return last === reason;
  };
  await until("The right reason", isSo).catch(() => {
    throw new Error(`The button "${reason ?? "is on"}" was expected, but it says "${last ?? "nothing, and is on"}"`);
  });
}

/** Fills in the token, and compares what the page says about it with the contract. */
export async function chooseToken(site: Site, page: Page, wallet: TestWallet, address: Address): Promise<LockedToken> {
  const { client } = site.stage;
  const token = await aboutToken(client, address);
  const balance = await balanceOf(client, address, wallet.address);
  const part = section(page, "Token");
  await part.getByRole("textbox", { name: "Token address" }).fill(getAddress(address));
  await says(part, `${token.symbol} ${token.name} In your wallet: ${amountText(balance, token)}`);
  equal(await part.getByTitle(exactText(balance, token), { exact: true }).count(), 1, "exact amounts of the wallet");
  return token;
}

/** Compares the review of all lines with the engine. */
async function showsReview(page: Page, schedules: readonly Schedule[], unit: Unit): Promise<void> {
  const review = section(page, "Review");
  const total = sumOf(schedules);
  await says(review, `Total ${exactText(total, unit)}`);
  await openTables(review);
  const { facts, tables } = await read(review);
  const addresses = new Set(schedules.map(({ beneficiary }) => lower(beneficiary))).size;
  const ends = schedules.map(({ start, duration }) => start + duration);
  const inOrder = (times: Iterable<bigint>) => [...times].sort((a, b) => (a < b ? -1 : 1));
  const [first = 0n] = inOrder(schedules.map(({ cliff }) => cliff));
  const last = inOrder(ends).at(-1) ?? 0n;
  const locks = `${count(schedules.length)} lock${schedules.length === 1 ? "" : "s"}`;
  const vestedBy = (time: bigint) =>
    schedules.reduce((sum, s) => sum + vested(s.amount, s.start, s.cliff, s.duration, time), 0n);
  // The page has the clock of this computer, and none of these schedules changes with every second.
  const free = vestedBy(BigInt(Math.floor(Date.now() / 1_000)));
  const wanted = [
    ["Total", exactText(total, unit)],
    ["Locks", `${locks} for ${count(addresses)} address${addresses === 1 ? "" : "es"}`],
    ["Nothing vests before", momentText(Number(first))],
    ["All vested by", momentText(Number(last))],
    ...(free > 0n ? [["Free right away", amountText(free, unit)]] : []),
  ];
  equal(
    [...facts].map(([name, { text }]) => [name, text]),
    wanted,
    "the facts of the review",
  );
  // At every date that a line names, the table has the sum of what has vested by then.
  ensure(tables.size === 1, `The review has ${tables.size} tables`);
  const rows = (tables.get("How much vests over time") ?? []).map(([time, sum]) => `${time?.text}: ${sum?.exact[0]}`);
  const dates = new Set(schedules.flatMap(({ start, cliff, duration }) => [start, cliff, start + duration]));
  // A long plan only has its months there.
  for (const date of dates.size > 24 ? [inOrder(dates)[0] ?? 0n, last] : dates) {
    const row = `${momentText(Number(date))}: ${exactText(vestedBy(date), unit)}`;
    ensure(rows.includes(row), `The table of the review doesn't have "${row}". It has ${rows.slice(0, 6).join(" | ")}`);
  }
}

/** The terms of a schedule as the contract writes them into the event of a new lock. */
const termsOf = ({ beneficiary, amount, start, cliff, duration, transferable }: Schedule) => ({
  beneficiary: lower(beneficiary),
  total: amount,
  start,
  cliff,
  duration,
  transferable,
});

/** Locks that exist now, and the transactions that made them. */
export interface CreatedHere {
  readonly ids: readonly bigint[];
  readonly receipts: readonly TransactionReceipt[];
}

/**
 * Goes from a filled table to the new locks: the box, the approval, and as many transactions as it takes. Everything is
 * compared with the contracts, and nothing but these tokens may have moved.
 */
export async function createFrom(
  site: Site,
  page: Page,
  wallet: TestWallet,
  token: LockedToken,
  schedules: readonly Schedule[],
): Promise<CreatedHere> {
  const { client, contracts, web } = site.stage;
  const total = sumOf(schedules);
  const allowance = () =>
    client.readContract({
      address: token.address,
      abi: erc20Abi,
      functionName: "allowance",
      args: [wallet.address, contracts.locks],
    });
  const before = await balanceOf(client, token.address, wallet.address);
  const sentBefore = wallet.sent.length;
  await showsReview(page, schedules, token);

  const [create, button] = [section(page, "Create"), nextButton(page)];
  await isOffFor(button, "Tick the box above first.");
  await page.getByRole("checkbox", { name: AGREEMENT }).check();
  await isOffFor(button, null);
  await says(create, `First you let the lock contract take exactly ${exactText(total, token)}, and nothing moves yet.`);
  equal(await textOf(button), `Approve ${amountText(total, token)}`, "the first button");
  await button.click();
  await page
    .getByRole("status")
    .filter({ hasText: `Approved ${amountText(total, token)}.` })
    .waitFor();
  equal(await allowance(), total, "what KirealLocks may take after the approval");

  const locks = `${count(schedules.length)} lock${schedules.length === 1 ? "" : "s"}`;
  await says(create, `The lock contract may take ${amountText(total, token)} now.`);
  equal(await textOf(button), `Create ${locks}`, "the second button");
  await button.click();
  const batches = Math.ceil(schedules.length / BATCH);
  const title = `${locks} exist${schedules.length === 1 ? "s" : ""} now`;
  await page
    .getByRole("heading", { level: 1, name: title, exact: true })
    .waitFor({ timeout: 30_000 + batches * 30_000 });
  await focusIsOnTitle(page);

  const receipts = await Promise.all(
    wallet.sent.slice(sentBefore + 1).map((hash) => client.waitForTransactionReceipt({ hash })),
  );
  const events = receipts.map((receipt) =>
    lockEventsIn(receipt, contracts.locks, "LockCreated").map(({ args }) => args),
  );
  equal(
    events.map(({ length }) => length),
    Array.from({ length: batches }, (_, i) => Math.min(BATCH, schedules.length - i * BATCH)),
    "how many locks each transaction made",
  );
  const made = events.flat();
  equal(
    made.map(({ lockId: _, token: of, creator, beneficiary, ...terms }) => ({
      of: lower(of),
      creator: lower(creator),
      beneficiary: lower(beneficiary),
      ...terms,
    })),
    schedules.map((schedule) => ({ of: token.address, creator: lower(wallet.address), ...termsOf(schedule) })),
    "the new locks in the contract",
  );
  equal(before - (await balanceOf(client, token.address, wallet.address)), total, "what has left the wallet");
  equal(await allowance(), 0n, "what KirealLocks may still take");

  const ids = made.map(({ lockId }) => lockId);
  const table = await rowsOf(section(page, /^New locks?$/).getByRole("table", { name: CREATED }));
  equal(
    table.map(([lock, to, amount, end]) => [
      lock?.text,
      lock?.href,
      to?.text,
      amount?.text,
      ...(amount?.exact ?? []),
      end?.text,
    ]),
    schedules.map(({ beneficiary, amount, start, duration }, i) => [
      `Lock ${ids[i]}`,
      `/locks/${ids[i]}`,
      shortHex(lower(beneficiary)),
      amountText(amount, token),
      exactText(amount, token),
      momentText(Number(start + duration)),
    ]),
    "the table of new locks",
  );
  equal(await site.copy(page, "Copy all links"), ids.map((id) => `${web}/locks/${id}`).join("\n"), "the copied links");
  equal(new URL(page.url()).hash, "", "what is left of the lines in the URL");
  return { ids, receipts };
}

/** The API doesn't know a lock in its first seconds, and says so. */
export const NEW_LOCK = /\/v1\/locks\/\d+ gave 404|status of 404/;

/** W7. Lines that were typed, pasted and loaded from a file become exactly these locks. */
export async function createsLocks(site: Site, play: Playground): Promise<string> {
  const { stage } = site;
  const { client } = stage;
  return play.withWallet(async (owner) => {
    const wallet = new TestWallet(owner, client);
    const { timestamp: now } = await client.getBlock({ blockTag: "latest" });
    const today = now - (now % DAY);
    const later = today + LATER;
    const units = 10n ** 18n;
    const to = Array.from({ length: 4 }, () => getAddress(newAddress()));
    const [first = "0x", second = "0x", third = "0x", fourth = "0x"] = to;
    /** What somebody writes, and the lock that has to come out of it. */
    const typed = {
      cells: [
        first,
        "1234,5",
        timeText(later),
        timeText(later + 30n * DAY + 750n * 60n),
        timeText(later + 365n * DAY),
        "yes",
      ],
      lock: {
        beneficiary: first,
        amount: (12_345n * units) / 10n,
        start: later,
        cliff: later + 30n * DAY + 750n * 60n,
        duration: 365n * DAY,
        transferable: true,
      },
    } as const;
    const pasted = [
      {
        // As a spreadsheet shows a large number. Without a cliff.
        cells: [
          second,
          "1,000,000.000000000000000001",
          timeText(later + 9n * HOUR),
          "",
          timeText(later + 30n * DAY + 5n),
          "no",
        ],
        lock: {
          beneficiary: second,
          amount: 1_000_000n * units + 1n,
          start: later + 9n * HOUR,
          cliff: later + 9n * HOUR,
          duration: 30n * DAY - 9n * HOUR + 5n,
          transferable: false,
        },
      },
      {
        // The smallest amount, all at once, with times as a program writes them.
        cells: [
          third,
          "0.000000000000000001",
          ...[1n, 30n * DAY + 61n, 30n * DAY + 61n].map((time) => String(later + time)),
          "",
        ],
        lock: {
          beneficiary: third,
          amount: 1n,
          start: later + 1n,
          cliff: later + 30n * DAY + 61n,
          duration: 30n * DAY + 60n,
          transferable: false,
        },
      },
    ] as const;
    const loaded = {
      // Has ended, so everything is free right away.
      cells: [
        fourth,
        "2,500.25",
        timeText(today - 30n * DAY),
        timeText(today - 20n * DAY),
        timeText(today - 10n * DAY),
        "true",
      ],
      lock: {
        beneficiary: fourth,
        amount: (250_025n * units) / 100n,
        start: today - 30n * DAY,
        cliff: today - 20n * DAY,
        duration: 20n * DAY,
        transferable: true,
      },
    } as const;
    const lines = [typed, ...pasted, loaded];
    const schedules = lines.map(({ lock }): Schedule => lock);
    const address = await play.mint(owner, wallet.address, sumOf(schedules) + 1n);

    return site.visit({ name: "W7", wallet, signed: true, allow: NEW_LOCK }, async (page) => {
      await site.open(page, NEW_LOCKS);
      await says(section(page, "Create"), "Connect the wallet that has the tokens.");
      await connect(page);
      const button = nextButton(page);
      await isOffFor(button, "Enter the token's address first.");
      const token = await chooseToken(site, page, wallet, address);
      await isOffFor(button, "Add at least one line first.");

      const names = ["beneficiary", "amount", "start", "cliff", "end"];
      for (const [index, name] of names.entries()) {
        const field = cell(page, 1, name);
        await field.click();
        await field.pressSequentially(typed.cells[index] ?? "");
      }
      await section(page, SCHEDULES)
        .getByRole("combobox", { name: "Line 1, transferable", exact: true })
        .selectOption("Yes");
      await page.getByRole("button", { name: "Add a line" }).click();
      const isReady = await cell(page, 2, "beneficiary").evaluate((field) => field === document.activeElement);
      equal(isReady, true, "whether somebody can write into the new line at once");
      await site.paste(page, pasted.map(({ cells }) => cells.join("\t")).join("\r\n"));
      await cell(page, 3, "beneficiary").waitFor();
      const file = [CSV_TITLES, loaded.cells.map((text) => `"${text}"`).join(",")];
      await loadFile(page, "locks.csv", `\uFEFF${file.join("\r\n")}\r\n`);
      await cell(page, 4, "beneficiary").waitFor();

      const words = (cells: Cells) => [...cells.slice(0, 5), /^(yes|true)$/.test(cells[5]) ? "yes" : "no"];
      equal(
        await tableOf(page),
        lines.map(({ cells }) => ({
          // Whoever writes numbers with a comma gets the point that the table means.
          cells: words(cells as unknown as Cells).map((text) => (text === typed.cells[1] ? "1234.5" : text)),
          problem: null,
        })),
        "what stands in the table",
      );
      const { ids, receipts } = await createFrom(site, page, wallet, token, schedules);
      equal(wallet.asked, [CONNECT, "eth_sendTransaction", "eth_sendTransaction"], "what the wallet was asked");

      // Its page is there at once, even if the index needs a moment.
      const [id = 0n] = ids;
      await page.getByRole("link", { name: `Lock ${id}`, exact: true }).click();
      await page.waitForURL(`**/locks/${id}`);
      const { answer } = await showsLock(site, page, id, { token, block: receipts[0]?.blockNumber ?? 0n });
      return `locks ${ids.join(", ")} with ${exactText(sumOf(schedules), token)}. The first one: "${answer}"`;
    });
  });
}

/** W7. A plan from the Vesting lab becomes locks, once its names have become addresses. */
export async function createsFromLab(site: Site, play: Playground): Promise<string> {
  const { client } = site.stage;
  return play.withWallet(async (owner) => {
    const wallet = new TestWallet(owner, client);
    const { timestamp: now } = await client.getBlock({ blockTag: "latest" });
    const today = now - (now % DAY);
    const [team, investor] = [getAddress(newAddress()), getAddress(newAddress())];
    const start = today + LATER;
    const schedules: readonly Schedule[] = [
      {
        beneficiary: team,
        amount: 40n * 10n ** 18n,
        start,
        cliff: start + 90n * DAY,
        duration: 360n * DAY,
        transferable: false,
      },
      {
        beneficiary: investor,
        amount: 25n * 10n ** 17n,
        start,
        cliff: start,
        duration: 30n * DAY,
        transferable: false,
      },
    ];
    const address = await play.mint(owner, wallet.address, sumOf(schedules));
    return site.visit({ name: "W7-lab", wallet, signed: true }, async (page) => {
      await site.open(page, "/lab/vesting");
      const plan = [
        ["Team", "40", timeText(start), timeText(start + 90n * DAY), timeText(start + 360n * DAY)],
        [investor, "2.5", timeText(start), "", timeText(start + 30n * DAY)],
      ];
      const names = ["name", "amount", "start", "cliff", "end"];
      for (const [index, texts] of plan.entries()) {
        if (index > 0) await page.getByRole("button", { name: "Add a line" }).click();
        for (const [i, text] of texts.entries()) await cell(page, index + 1, names[i] ?? "").fill(text);
      }
      await says(page, `All ${amountText(sumOf(schedules), { symbol: "tokens", decimals: 18 })} would be unlocked by`);
      await says(page, "Locks go to addresses, not to names. You can enter the addresses on the next page.");
      await page.getByRole("link", { name: "Turn this into locks" }).click();
      await page.waitForURL(`**${NEW_LOCKS}#*`);

      await says(
        section(page, SCHEDULES),
        "These lines came with the link. Check every address and amount before you go on.",
      );
      equal(
        await tableOf(page),
        plan.map((texts, index) => ({
          cells: [...texts, "no"],
          problem: index === 0 ? "Line 1: enter the address of the beneficiary." : null,
        })),
        "the lines from the lab",
      );
      await connect(page);
      const token = await chooseToken(site, page, wallet, address);
      await isOffFor(nextButton(page), "Finish line 1 first.");
      await cell(page, 1, "beneficiary").fill(team);
      const { ids } = await createFrom(site, page, wallet, token, schedules);
      return `a plan with two lines became locks ${ids.join(" and ")}`;
    });
  });
}

/** W11, for new locks. After a refusal everything is still there, and one more click goes on. */
export async function createTrouble(site: Site, play: Playground): Promise<string> {
  const { stage } = site;
  const { client, contracts } = stage;
  return play.withWallet(async (owner) => {
    const { timestamp: now } = await client.getBlock({ blockTag: "latest" });
    const start = now - (now % DAY) + LATER;
    const one: Schedule = {
      beneficiary: newAddress(),
      amount: 10n ** 18n + 1n,
      start,
      cliff: start,
      duration: 60n * DAY,
      transferable: false,
    };
    const poor = emptyWallet(stage, owner.chain);
    // One lock and a half, so that the wallet still has something after it.
    const address = await play.mint(owner, owner.account.address, (3n * one.amount) / 2n);
    await play.mint(owner, poor.address, one.amount);
    const before = await balanceOf(client, address, owner.account.address);
    const allowanceOf = (wallet: Address) =>
      client.readContract({
        address,
        abi: erc20Abi,
        functionName: "allowance",
        args: [wallet, contracts.locks],
      });
    const path = linkFor(address, [one]);
    const open = async (page: Page) => {
      await site.open(page, path);
      await connect(page);
      await page.getByRole("checkbox", { name: AGREEMENT }).check();
      return section(page, "Create");
    };
    const said = await troubleWith(site, owner, poor, {
      name: "W11-create",
      button: /^Approve /,
      open,
      untouched: async (wallet) => equal(await allowanceOf(wallet), 0n, "what KirealLocks may take"),
    });

    const wallet = new TestWallet(owner, client);
    return site.visit({ name: "W11-create-again", wallet, signed: true }, async (page) => {
      const part = await open(page);
      await part.getByRole("button", { name: /^Approve / }).click();
      const create = part.getByRole("button", { name: "Create 1 lock" });
      await create.waitFor();
      await isOffFor(create, null);
      wallet.declines = true;
      await create.click();
      await says(part.getByRole("alert"), DECLINED);
      equal(await balanceOf(client, address, wallet.address), before, "what the wallet has after it said no");
      const kept = new URLSearchParams(new URL(page.url()).hash.slice(1));
      equal([kept.get("token"), kept.get("asked")], [address, null], "what the URL knows after that");
      equal(
        (await tableOf(page)).map(({ problem }) => problem),
        [null],
        "problems of the line that is still there",
      );

      wallet.declines = false;
      await create.click();
      await page.getByRole("heading", { level: 1, name: "1 lock exists now" }).waitFor({ timeout: 60_000 });
      const receipt = await client.waitForTransactionReceipt({ hash: wallet.sent.at(-1) ?? "0x" });
      const events = lockEventsIn(receipt, contracts.locks, "LockCreated").map(({ args }) => args.total);
      equal([wallet.sent.length, events], [2, [one.amount]], "transactions and new locks in the end");
      return `${said}. A new lock could also be declined after its approval, and then created with another click`;
    });
  });
}

/** L6. A file with 250 lines, of which three are wrong, becomes 250 locks. Gives back everything that was made. */
export async function longFile(
  site: Site,
  owner: Wallet,
  address: Address,
): Promise<CreatedHere & { readonly schedules: readonly Schedule[] }> {
  const { client } = site.stage;
  const { timestamp: now } = await client.getBlock({ blockTag: "latest" });
  const today = now - (now % DAY);
  const schedules = Array.from({ length: 250 }, (_, i): Schedule => {
    const start = today + LATER + BigInt(i) * HOUR;
    return {
      beneficiary: getAddress(newAddress()),
      amount: 10n ** 15n + BigInt(i) * 7_777_777n,
      start,
      cliff: i % 2 === 0 ? start : start + 5n * DAY,
      duration: 30n * DAY + BigInt(i) * 601n,
      transferable: i % 3 === 0,
    };
  });
  await mint(client, owner, address, sumOf(schedules));

  const good = schedules.map((one) => csvOf(one, 18).split(","));
  /** What is wrong with three of the lines: the field, what stands there, and what the page has to say. */
  const wrong = [
    [3, 0, withTypo(schedules[2]?.beneficiary ?? "0x"), "this address has a typo. Copy it again."],
    [125, 4, good[124]?.[2] ?? "", "the end has to be at least an hour after the start."],
    [250, 1, "0.0000000000000000001", "enter an amount, with at most 18 decimals."],
  ] as const;
  const written = good.map((cells) => [...cells]);
  for (const [line, field, text] of wrong) (written[line - 1] as string[])[field] = text;

  const wallet = new TestWallet(owner, client);
  return site.visit({ name: "L6", wallet, signed: true }, async (page) => {
    await site.open(page, NEW_LOCKS);
    await connect(page);
    const token = await chooseToken(site, page, wallet, address);
    await loadFile(page, "team.csv", [CSV_TITLES, ...written.map((cells) => cells.join(",")), ""].join("\n"));
    const part = section(page, SCHEDULES);
    await says(part, "3 lines need a change.");
    const problems = new Map<number, string>(wrong.map(([line, , , words]) => [line, `Line ${line}: ${words}`]));
    equal(
      await tableOf(page),
      written.map((cells, i) => ({ cells, problem: problems.get(i + 1) ?? null })),
      "the lines of the file, with one error for each wrong one",
    );
    const list = part.getByRole("list", { name: "Lines that need a change" }).getByRole("button");
    equal(
      await list.allInnerTexts(),
      wrong.map(([line]) => `Line ${line}`),
      "the lines that the page names",
    );
    await isOffFor(nextButton(page), "Finish lines 3, 125 and 250 first.");
    equal(await textOf(nextButton(page)), "Create 250 locks", "the button that waits for them");

    for (const [line, field] of wrong) {
      await list.filter({ hasText: new RegExp(`^Line ${line}$`) }).click();
      const isThere = await cell(page, line, "beneficiary").evaluate((input) => input === document.activeElement);
      equal(isThere, true, `whether the button leads to line ${line}`);
      const name = ["beneficiary", "amount", "start", "cliff", "end"][field] ?? "";
      await cell(page, line, name).fill(good[line - 1]?.[field] ?? "");
    }
    await until("The end of all problems", async () => (await tableOf(page)).every(({ problem }) => problem === null));
    await says(part, "This takes 3 transactions.");
    const created = await createFrom(site, page, wallet, token, schedules);
    equal(wallet.sent.length, 4, "transactions, with the approval");
    return { ...created, schedules };
  });
}
