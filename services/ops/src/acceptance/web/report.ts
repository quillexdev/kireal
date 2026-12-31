/// <reference lib="dom" />
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type Report, tokenSchema } from "@kireal/api/schemas";
import { computeReport, parseResult, parseSnapshot, route, spotValue } from "@kireal/engine";
import { formatExact } from "@kireal/engine/format";
import type { Locator, Page } from "@playwright/test";
import { ensure, equal } from "../suite.ts";
import {
  amountText,
  answerText,
  assetOf,
  count,
  dryText,
  momentText,
  percent,
  ratioText,
  shortHex,
} from "./expected.ts";
import { type Site, says, textOf, until } from "./site.ts";
import type { Stage } from "./stage.ts";
import { intercept, pretend, section, showsReport } from "./token.ts";

const CUSTOM = "Your amount";
const NO_CUSTOM = "Custom amounts aren't available, because this token's pools can only be priced by Uniswap's quoter.";
const WITHOUT_HOOKED = "Pools with a hook don't count here, because only Uniswap's quoter can price them.";

/** W4. The slider and amounts of one's own, against the engine that runs here on the same snapshot. */
export async function sizesAndAmounts(site: Site, report: Report): Promise<string> {
  const { hash, token, quote, reference } = report;
  const snapshot = await site.stage.api.file(hash, "snapshot");
  const computed = computeReport(snapshot);
  equal(computed.hash, hash, "the hash that the engine computes here");
  const { sizes } = parseResult(computed.result);
  const { pools, hooked, supply } = parseSnapshot(snapshot);
  const asset = assetOf(quote.asset);

  return site.visit({ name: `W4-${token.address}-${quote.asset}` }, async (page) => {
    await site.open(page, `/r/${hash}`);
    const slider = page.getByRole("slider", { name: "Sale size", exact: true });
    const table = section(page, "Pools").getByRole("table").first();
    await slider.press("Home");
    for (const { bps, amount, faceValue, best, legs, sold } of sizes) {
      const share = percent(bps);
      const got = `${amountText(best.out, asset)} of ${amountText(faceValue, asset)} face value`;
      const words =
        best.source === "none"
          ? `No pool would quote a sale of ${share}.`
          : `Selling ${share}, or ${amountText(amount, token)}, would get ${got}.`;
      equal(await slider.getAttribute("aria-valuetext"), words, `the slider at ${share}`);
      const picture = await page.locator("main").getByRole("img").first().getAttribute("aria-label");
      equal(picture, bps === 10_000 ? answerText(report) : words, `the picture at ${share}`);
      if (pools.length > 0) {
        const rows = await table.getByRole("row").all();
        const shown = await Promise.all(
          rows.slice(1).map(async (row) => {
            const cells = await Promise.all((await row.getByRole("cell").all()).map(textOf));
            return cells.slice(3, 5);
          }),
        );
        const wanted = pools.map((_, index) => {
          const leg = legs.find(({ pool }) => pool === index);
          return [ratioText(leg?.sold ?? 0n, amount) ?? "0%", amountText(leg?.out ?? 0n, asset)];
        });
        equal(shown, wanted, `what each pool takes and pays at ${share}`);
      }
      if (best.source === "engine") ensure(sold <= amount, `The engine sold more than ${share}`);
      await slider.press("ArrowRight");
    }
    equal(
      (await slider.getAttribute("aria-valuenow")) ?? (await slider.inputValue()),
      "7",
      "the last place of the slider",
    );

    if (pools.length === 0) {
      await says(page, NO_CUSTOM);
      return `${token.symbol}: ${sizes.length} sizes, and no amounts of one's own`;
    }
    if (report.hookedPools.length > 0) await says(page, WITHOUT_HOOKED);
    const field = page.getByRole("textbox", { name: CUSTOM });
    const said = page.locator("main p[aria-live=polite]").last();
    const whole = 10n ** BigInt(token.decimals);
    const sellable = sizes.at(-1)?.amount ?? 0n;
    const wanted = [1n, whole, sellable / 3n, sellable / 2n + 1n, sellable, supply].filter(
      (amount) => amount > 0n && amount <= supply,
    );
    const price = reference.kind === "pool" ? pools[reference.index] : hooked[reference.index];
    ensure(price !== undefined, "The report's price comes from a pool that isn't in its snapshot");
    for (const amount of wanted) {
      // With thousands separators, as people copy it from the page.
      await field.fill(formatExact(amount, token.decimals));
      const { used, out } = route(pools, amount);
      const spot = spotValue(price, amount);
      const gap = spot - out;
      const impact = ratioText(gap < 0n ? -gap : gap, spot);
      const sentence =
        `Selling ${amountText(amount, token)} would get ${amountText(out, asset)}` +
        `${impact === null ? "" : `, ${impact} ${gap < 0n ? "above" : "below"} the current price`}.` +
        `${used < amount ? ` ${dryText(report, used)}` : ""}`;
      await until(`"${sentence}"`, async () => (await textOf(said)) === sentence).catch(async (error: Error) => {
        throw new Error(`${error.message}. The page says "${await textOf(said)}"`);
      });
      const exact = `${formatExact(out, asset.decimals)} ${asset.symbol}`;
      equal(await said.locator("[title]").nth(1).getAttribute("title"), exact, "the exact amount in the tooltip");
    }
    for (const [text, problem] of [
      ["a lot", "Enter a number, such as 1500 or 0.25."],
      ["-1", "Enter a number, such as 1500 or 0.25."],
      [formatExact(supply + 1n, token.decimals), "That's more than the whole supply."],
    ] as const) {
      await field.fill(text);
      const id = await field.getAttribute("aria-describedby");
      equal(await textOf(page.locator(`[id="${id}"]`)), problem, `the remark about "${text}"`);
      equal(await textOf(said), "", `the answer to "${text}"`);
    }
    return `${token.symbol} in ${pools.length} pools: ${sizes.length} sizes and ${wanted.length} amounts of one's own`;
  });
}

/** Lets the browser compute the report on the page again, and waits for what it says. */
export async function recompute(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "Recompute", exact: true }).click();
  const outcome = section(page, "About this report").getByRole("status").filter({ hasText: "Published" });
  await outcome.waitFor();
  return outcome;
}

/**
 * W5. The browser computes the report again: from the real snapshot, a changed one, and one that can't be read. It also
 * notices if the snapshot is right, but not the numbers on the page.
 */
export async function recomputes(site: Site, report: Report): Promise<string> {
  const { hash } = report;
  const path = `/r/${hash}`;
  const snapshot = await site.stage.api.file(hash, "snapshot");

  await site.visit({ name: "W5-match" }, async (page) => {
    await site.open(page, path);
    const outcome = await recompute(page);
    await says(outcome, "Match Your browser computed the same report, byte for byte.");
    await says(outcome, `Published ${hash} Computed here ${hash}`);
    const link = outcome.getByRole("link", { name: "Check the inputs too" });
    equal(await link.getAttribute("href"), `/verify?report=${hash}`, "where the inputs can be checked");

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Download snapshot" }).click(),
    ]);
    equal(download.suggestedFilename(), `kireal-${hash.slice(2, 10)}.snapshot.txt`, "the name of the snapshot file");
    ensure(
      Buffer.from(snapshot).equals(await readFile(await download.path())),
      "The downloaded snapshot is another one",
    );
  });

  // One digit of the supply, on its way to the browser. The file is still a valid snapshot.
  const text = new TextDecoder().decode(snapshot);
  const changed = text.replace(
    /^(supply,\d*)(\d)$/m,
    (_, start: string, digit: string) => `${start}${digit === "0" ? 1 : Number(digit) - 1}`,
  );
  ensure(changed !== text && changed.length === text.length, "The snapshot has no supply that could be changed");
  const other = computeReport(new TextEncoder().encode(changed)).hash;
  // Its first letter. Nothing can read it any more.
  const broken = `K${text.slice(1)}`;
  for (const [name, body, computed] of [
    ["W5-changed", changed, other],
    ["W5-broken", broken, "The snapshot can't be read"],
  ] as const) {
    await site.visit({ name }, async (page) => {
      await intercept(page, `/v1/reports/${hash}/snapshot`, (route) =>
        route.fulfill({ contentType: "text/plain", body }),
      );
      await site.open(page, path);
      const outcome = await recompute(page);
      const words = "No match Your browser got a different result. Don't rely on this report, and tell us about it.";
      await says(outcome, words);
      await says(outcome, `Published ${hash} Computed here ${computed}`);
      const href = await outcome.getByRole("link", { name: "Open an issue" }).getAttribute("href");
      ensure(decodeURIComponent(href ?? "").includes(hash), "The issue doesn't say which report it's about");
    });
  }

  // A report's own page comes from the server with its numbers. The page of a token always asks for them.
  await site.visit({ name: "W5-numbers", signed: true }, async (page) => {
    const twice = ({ best, ...size }: Report["sizes"][number]) => ({
      ...size,
      best: { ...best, out: String(2n * BigInt(best.out)) },
    });
    const wrong = { ...report, sizes: report.sizes.map(twice) };
    await pretend(page, wrong);
    await site.open(page, `/t/${report.token.address}`);
    await showsReport(page, wrong);
    const outcome = await recompute(page);
    const words = "No match The report's file is right, but this site shows other numbers for it.";
    await says(outcome, `${words} Don't rely on them, and tell us about it.`);
    await says(outcome, `Published ${hash} Computed here ${hash}`);
  });
  return "a match, and no match for a changed file, a broken file and changed numbers";
}

/** What a messenger learns about a link. It runs no scripts, so the server has to send everything in the head. */
async function previewOf(page: Page, link: string, signal: AbortSignal): Promise<ReadonlyMap<string, string>> {
  const answer = await fetch(link, { headers: { "User-Agent": "Twitterbot/1.0" }, signal });
  return new Map(
    await page.evaluate(
      (html) => {
        const { head } = new DOMParser().parseFromString(html, "text/html");
        const tags = [...head.querySelectorAll("meta[content]")];
        const nameOf = (tag: Element) => tag.getAttribute("property") ?? tag.getAttribute("name") ?? "";
        return tags.map((tag): [string, string] => [nameOf(tag), tag.getAttribute("content") ?? ""]);
      },
      await answer.text(),
    ),
  );
}

/** The picture for messages that a page names, as a messenger gets it. */
async function pictureOf(preview: ReadonlyMap<string, string>, { web, signal }: Stage): Promise<Buffer> {
  const size = [preview.get("og:image:width"), preview.get("og:image:height")];
  equal(size, ["1200", "630"], "the size that messengers are told");
  const url = preview.get("og:image") ?? "";
  ensure(url.startsWith(`${web}/`), `The picture for messages is at "${url}", which isn't on this site`);
  const answer = await fetch(url, { signal });
  equal([answer.status, answer.headers.get("content-type")], [200, "image/png"], "the picture for messages");
  const png = Buffer.from(await answer.arrayBuffer());
  ensure(png.subarray(1, 4).toString() === "PNG", "The picture for messages isn't a PNG file");
  equal([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630], "its width and height");
  return png;
}

/**
 * Runs in the page. Finds the box in a picture by its frame, and says how much of it the streak fills, from 0 to 1. The
 * end of a streak is uneven, so a column counts if half of it has the streak's color. That leaves out all words, too.
 * `words` is how much of the space above the box is written on.
 */
async function measureBox(base64: string): Promise<{ readonly share: number; readonly words: number }> {
  const bytes = Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0));
  const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  const { width, height } = image;
  const drawing = new OffscreenCanvas(width, height).getContext("2d");
  if (!drawing) throw new Error("This browser can't read pictures");
  drawing.drawImage(image, 0, 0);
  const { data } = drawing.getImageData(0, 0, width, height);
  const has = (x: number, y: number, color: readonly number[]) =>
    color.every((part, i) => Math.abs((data[4 * (y * width + x) + i] ?? 0) - part) <= 8);
  const [ink, streak] = [
    [23, 26, 33],
    [142, 27, 82],
  ];
  const inkIn = (y: number) => {
    const found: number[] = [];
    for (let x = 0; x < width; x++) if (has(x, y, ink)) found.push(x);
    return found;
  };
  const lines = Array.from({ length: height }, (_, y) => inkIn(y));
  // Only the frame's upper and lower edge are ink almost all the way.
  const edges = lines.flatMap((line, y) => (line.length > 0.8 * width ? [y] : []));
  const [top = 0, bottom = 0] = [edges[0], edges.at(-1)];
  const [left = 0, right = 0] = [lines[top]?.[0], lines[top]?.at(-1)];
  let filled = 0;
  for (let x = left; x <= right; x++) {
    let colored = 0;
    for (let y = top; y <= bottom; y++) if (has(x, y, streak)) colored++;
    if (2 * colored >= bottom - top) filled++;
  }
  const written = lines.slice(0, top).reduce((sum, line) => sum + line.length, 0);
  return { share: filled / (right - left + 1), words: written / (width * top) };
}

/** Fails if the picture of a report shows another share than the report has, or says nothing. */
async function showsShare(page: Page, png: Buffer, { hash, sizes }: Report): Promise<string> {
  const { share, words } = await page.evaluate(measureBox, png.toString("base64"));
  const whole = sizes.at(-1);
  // Without an answer for the whole, the box is only hatched.
  const [exit, face] =
    whole && whole.best.source !== "none" ? [BigInt(whole.best.out), BigInt(whole.faceValue)] : [0n, 0n];
  const wanted = face === 0n ? 0 : Math.min(1, Number((exit * 10_000n) / face) / 10_000);
  const shown = `${(100 * share).toFixed(1)}% of the box`;
  // Because of its uneven end, a streak measures up to half a percent less than it stands for.
  ensure(
    Math.abs(share - wanted) <= 0.01,
    `The picture of ${shortHex(hash)} fills ${shown} instead of ${(100 * wanted).toFixed(1)}%`,
  );
  ensure(words > 0.01, `The picture of ${shortHex(hash)} has no words`);
  return shown;
}

/** W6. A copied link shows the same report to somebody else, and has a picture of it for messages. */
export async function sharedLink(site: Site, report: Report, others: readonly Report[]): Promise<string> {
  const { stage } = site;
  const { api, web, pictures, signal } = stage;
  const { hash, token, blockNumber, blockTime } = report;
  const link = await site.visit({ name: "W6-copy" }, async (page) => {
    await site.open(page, `/r/${hash}`);
    return site.copy(page, "Copy link");
  });
  equal(link, `${web}/r/${hash}`, "the copied link");

  const seen = await site.visit({ name: "W6-link", width: 360 }, async (page) => {
    await site.open(page, link.slice(web.length));
    await says(page, `This is a snapshot from block ${count(blockNumber)}, ${momentText(blockTime)}.`);
    await showsReport(page, report);
    const latest = page.getByRole("link", { name: "See the latest" });
    equal(await latest.getAttribute("href"), `/t/${token.address}`, "where the newest report is");

    const title = `${token.symbol ?? "tokens"} at block ${count(blockNumber)} · Kireal`;
    equal(await page.title(), title, "the title of the page");
    equal(await page.locator("link[rel=canonical]").getAttribute("href"), link, "the canonical address");

    const preview = await previewOf(page, link, signal);
    equal(preview.get("og:title"), title, "the title in messages");
    equal(preview.get("description"), answerText(report), "the description of the page");
    equal(preview.get("og:description"), answerText(report), "the description in messages");
    equal(preview.get("twitter:card"), "summary_large_image", "the kind of card");
    equal(preview.get("og:image:alt"), answerText(report), "what the picture for messages says to a screen reader");
    const png = await pictureOf(preview, stage);
    await writeFile(join(pictures, "share-image.png"), png);
    const share = await showsShare(page, png, report);

    // The page of a token has the picture of its newest report. A newer one can arrive between two questions.
    const { address } = (others[0] ?? report).token;
    for (let tries = 1; ; tries++) {
      const newest = async () => {
        const { reports } = await api.get(`/v1/tokens/${address}`, tokenSchema);
        return reports.ETH ?? reports.USDG;
      };
      const before = await newest();
      ensure(before !== null, `The token ${address} has no report any more`);
      const [one, other] = await Promise.all([
        previewOf(page, `${web}/r/${before.hash}`, signal),
        previewOf(page, `${web}/t/${address}`, signal),
      ]);
      const [ofReport, ofToken] = await Promise.all([pictureOf(one, stage), pictureOf(other, stage)]);
      if ((await newest())?.hash !== before.hash && tries < 3) continue;
      equal(other.get("og:image:alt"), answerText(before), "what the picture of a token says to a screen reader");
      ensure(ofToken.equals(ofReport), `The page of ${address} has another picture than its newest report`);
      await showsShare(page, ofToken, before);
      if (before.hash !== hash) ensure(!ofToken.equals(png), "Two reports have the same picture");
      return `its picture shows ${share} and has ${(png.length / 1_000).toFixed(0)} KB`;
    }
  });

  await site.visit({ name: "W6-unknown", allow: /status of 404|gave 404/ }, async (page) => {
    await site.open(page, `/r/0x${"0".repeat(64)}`, 404);
    await says(page, "We couldn't find that page.");
  });
  return `${shortHex(hash)} says the same behind its link, and ${seen}`;
}
