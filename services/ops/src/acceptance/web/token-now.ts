import { historyPoint, type Report, type Token, tokenSchema } from "@kireal/api/schemas";
import { type Address, computeReport, parseResult, parseSnapshot, route, vested } from "@kireal/engine";
import type { Page, Response } from "@playwright/test";
import { z } from "zod";
import { createLocks, type Schedule } from "../../lib/locks.ts";
import { approve, mint } from "../../lib/test-tokens.ts";
import { ensure, equal } from "../suite.ts";
import { amountText, assetOf, exactText, momentText, ratioText, unlockRows } from "./expected.ts";
import { openTables, rowsOf, type Site, says, settle, textOf, until } from "./site.ts";
import type { Playground, Stage } from "./stage.ts";
import { intercept, section, shownReport, showsReport } from "./token.ts";

const HOUR = 3_600n;
const DAY = 24n * HOUR;
const HISTORY = "Exit ratio over time";
const UNLOCKS = "Unlocks in the next 90 days";
const NO_UNLOCKS = "No Kireal locks release this token in the next 90 days.";

/** A token that isn't new any more. */
export interface PastToken {
  readonly address: Address;
  /** Three reports with different numbers. The oldest is the first one. */
  readonly reports: readonly Report[];
  /** Its locks. Most of them release something within the next 90 days. */
  readonly schedules: readonly Schedule[];
}

/** Makes such a token. It takes about 70 seconds, because the API gives out a report again for 30 seconds. */
export async function tokenWithPast({ api, client, contracts }: Stage, play: Playground): Promise<PastToken> {
  const address = await play.newToken();
  const first = await api.report(address, "ETH");
  const after = (last: Report) =>
    until(
      "A newer report",
      async () => {
        const next = await api.report(address, "ETH");
        return next.hash !== last.hash && next;
      },
      90,
      3,
    );

  const units = 10n ** BigInt(first.token.decimals);
  const { timestamp: now } = await client.getBlock({ blockTag: "latest" });
  const schedules = await play.withWallet(async (maker) => {
    const plan = [
      // A part comes at the cliff, and the rest bit by bit.
      { amount: 200_000n * units + 1n, start: now - HOUR, cliff: now + 3n * DAY, duration: 63n * DAY },
      // Everything at once.
      { amount: 50_000n * units, start: now, cliff: now + 10n * DAY, duration: 10n * DAY },
      // Goes on after the 90 days.
      { amount: 300_000n * units + 7n, start: now + 4n * DAY, cliff: now + 4n * DAY, duration: 200n * DAY },
      // Has ended. Nothing more unlocks, whether somebody releases it or not.
      { amount: 10_000n * units, start: now - 3n * HOUR, cliff: now - 3n * HOUR, duration: HOUR },
    ].map((one): Schedule => ({ ...one, beneficiary: maker.account.address, transferable: false }));
    const total = plan.reduce((sum, { amount }) => sum + amount, 0n);
    await mint(client, maker, address, total);
    await approve(client, maker, address, contracts.locks, total);
    await createLocks(client, maker, contracts.locks, address, plan);
    return plan;
  });
  const second = await after(first);
  // With more tokens to sell, everything together gets a smaller part of its face value.
  await play.withWallet((wallet) => mint(client, wallet, address, 1_500_000n * units));
  return { address, reports: [first, second, await after(second)], schedules };
}

/** What the API answers to a page under this path. The newest answer counts, because a page may ask twice. */
function answersTo<T extends z.ZodType>(page: Page, path: string, schema: T): () => Promise<z.output<T>> {
  let newest: Response | null = null;
  page.on("response", (response) => {
    const isAnswer = response.request().method() === "GET" && new URL(response.url()).pathname === path;
    if (isAnswer && response.ok()) newest = response;
  });
  return async () => schema.parse(await (await until(`An answer of ${path}`, async () => newest)).json());
}

/** Waits until the page of a token shows its newest report, and everything that belongs to it. */
async function openToken(site: Site, page: Page, address: Address): Promise<void> {
  await site.open(page, `/t/${address}`);
  await settle(page);
  const isUpdating = async () => (await textOf(page.locator("main"))).includes("Updating.");
  await until("The end of the update", async () => !(await isUpdating()), 60);
  await settle(page);
}

/** W3. A token's history has every report about it, and the newest one is the first in the table. */
export async function reportHistory(site: Site, { address, reports }: PastToken): Promise<string> {
  // From the snapshots, with the engine that runs here.
  const known = await Promise.all(
    reports.map(async ({ hash, blockTime }) => {
      const computed = computeReport(await site.stage.api.file(hash, "snapshot"));
      equal(computed.hash, hash, "the hash that the engine computes here");
      const whole = parseResult(computed.result).sizes.at(-1);
      return { hash, blockTime, face: String(whole?.faceValue), exitFull: String(whole?.best.out) };
    }),
  );
  const ratios = known.map(({ exitFull, face }) => ratioText(exitFull, face));
  equal(new Set(ratios).size, known.length, `different ratios among ${ratios.join(", ")}`);

  return site.visit({ name: "W3-history", signed: true }, async (page) => {
    const answer = answersTo(page, `/v1/tokens/${address}/history`, z.object({ items: z.array(historyPoint) }));
    await openToken(site, page, address);
    const part = section(page, "History");
    await openTables(part);
    const { items } = await answer();
    const points = items.map(({ hash, blockTime, face, exitFull }) => ({ hash, blockTime, face, exitFull }));
    equal(points.slice(0, known.length), known, "the oldest reports in the API's history");

    const asset = assetOf("ETH");
    const shown = (await rowsOf(part.getByRole("table", { name: HISTORY }))).map(([time, exit, ratio]) => ({
      time: [time?.text, time?.href],
      exit: [exit?.text, ...(exit?.exact ?? [])],
      ratio: ratio?.text ?? null,
    }));
    const wanted = points.toReversed().map(({ hash, blockTime, face, exitFull }) => ({
      time: [momentText(blockTime), `/r/${hash}`],
      exit: [amountText(exitFull ?? "0", asset), exactText(exitFull ?? "0", asset)],
      ratio: ratioText(exitFull ?? "0", face),
    }));
    equal(shown, wanted, "the table of the history");

    const slider = part.getByRole("slider", { name: HISTORY });
    const readings: (string | null)[] = [];
    for (const [index] of points.entries()) {
      await slider.press(index === 0 ? "Home" : "ArrowRight");
      readings.push(await slider.getAttribute("aria-valuetext"));
    }
    equal(
      readings,
      points.map(
        (point) => `${momentText(point.blockTime)}: ${ratioText(point.exitFull ?? "0", point.face)} of face value`,
      ),
      "what the chart says from its first point to its last",
    );

    // An old report is still there, with everything that it said.
    await part.getByRole("table", { name: HISTORY }).getByRole("link").last().click();
    await page.waitForURL(`**/r/${known[0]?.hash}`);
    await showsReport(page, reports[0] as Report);
    return `${points.length} reports, from ${ratios[0]} to ${ratioText(points.at(-1)?.exitFull ?? "0", points.at(-1)?.face ?? "0")}`;
  });
}

/**
 * W3. Most people open a token whose last report is old, so a new one is made while they look. The page then shows it,
 * and the history further down has to know it.
 */
export async function newestInHistory(site: Site, { address, reports }: PastToken): Promise<string> {
  // Until then, the API gives out the last report again.
  await new Promise((next) => setTimeout(next, 31_000));
  return site.visit({ name: "W3-newest", signed: true }, async (page) => {
    await openToken(site, page, address);
    const { hash, blockTime } = await shownReport(site, page);
    ensure(!reports.some((old) => old.hash === hash), "The page still shows a report from before");
    const part = section(page, "History");
    await openTables(part);
    const times = async () =>
      (await rowsOf(part.getByRole("table", { name: HISTORY }))).map(([time]) => `${time?.href} from ${time?.text}`);
    const mine = `/r/${hash} from ${momentText(blockTime)}`;
    await until("The report in the history", async () => (await times()).includes(mine)).catch(async () => {
      throw new Error(`The page shows ${mine}, but the newest report in its history is ${(await times())[0]}`);
    });
    return `${mine} is on the page and in its history`;
  });
}

/** What vests on each UTC day of the 90 days after a moment, as the engine computes it. */
function unlocksAfter(asOf: bigint, schedules: readonly Schedule[]): Token["unlocks"] {
  const vestedBy = (time: bigint) =>
    schedules.reduce((sum, s) => sum + vested(s.amount, s.start, s.cliff, s.duration, time), 0n);
  const end = asOf + 90n * DAY;
  const days: { day: number; amount: string }[] = [];
  let seen = vestedBy(asOf);
  for (let day = asOf - (asOf % DAY); day <= end; day += DAY) {
    const lastSecond = day + DAY - 1n;
    const now = vestedBy(lastSecond < end ? lastSecond : end);
    if (now > seen) days.push({ day: Number(day), amount: String(now - seen) });
    seen = now;
  }
  return days;
}

/** W3. What unlocks in the next 90 days, week by week, and what the pools of the report on the page would pay for it. */
export async function unlocksAhead(site: Site, { address, schedules }: PastToken): Promise<string> {
  return site.visit({ name: "W3-unlocks", signed: true }, async (page) => {
    const answer = answersTo(page, `/v1/tokens/${address}`, tokenSchema);
    const table = section(page, UNLOCKS).getByRole("table", { name: UNLOCKS });
    /** Compares the table with what the page was told, and with the engine. */
    const shows = async ({ unlocks }: Token) => {
      const { hash, token, quote } = await shownReport(site, page);
      const { pools } = parseSnapshot(await site.stage.api.file(hash, "snapshot"));
      const asset = assetOf(quote.asset);
      const rows = unlockRows(unlocks);
      const wanted = rows.map(({ name, amount }) => {
        const { out } = route(pools, amount);
        return [
          name,
          amountText(amount, token),
          exactText(amount, token),
          amountText(out, asset),
          exactText(out, asset),
        ];
      });
      await until("The end of computing", async () => !(await textOf(table)).includes("…"));
      const shown = (await rowsOf(table)).map((cells) => cells.flatMap(({ text, exact }) => [text, ...exact]));
      equal(shown, wanted, "what unlocks, and what today's pools would pay for it");
      return rows;
    };

    await openToken(site, page, address);
    const real = await answer();
    equal(real.unlocks, unlocksAfter(BigInt(real.asOf), schedules), "what vests on each of the next 90 days");
    ensure(real.unlocks.length > 14, `Only ${real.unlocks.length} days have something`);
    const rows = await shows(real);

    // Most tokens only have a few such days. Then each of them has its own row, and one alone needs no sum.
    let few = real;
    await intercept(page, `/v1/tokens/${address}`, (route) => route.fulfill({ json: few }));
    for (const days of [3, 1]) {
      few = { ...real, unlocks: real.unlocks.slice(0, days) };
      await openToken(site, page, address);
      equal((await shows(few)).length, days === 1 ? 1 : days + 1, `rows for ${days} days`);
    }
    few = { ...real, unlocks: [] };
    await openToken(site, page, address);
    await says(section(page, UNLOCKS), NO_UNLOCKS);
    return `${real.unlocks.length} days in ${rows.length - 1} weeks. ${rows[0]?.name} brings ${amountText(rows[0]?.amount ?? 0n, real.token)}`;
  });
}
