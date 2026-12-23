import { pageOf, type ReportItem, reportItem, tokenRef } from "@kireal/api/schemas";
import { sleep } from "@kireal/service-shared/shutdown";
import type { Page } from "@playwright/test";
import { ensure, equal } from "../suite.ts";
import { amountText, assetOf, count, momentText, ratioText, shortHex } from "./expected.ts";
import { type Site, says, settle, textOf, until } from "./site.ts";

const PROMPT = "Paste a token address or search by symbol";
const PICTURE =
  "The outline is a token's face value. The filled part is its exit value, which is what the pools would really pay.";

/** W1. The first page, compared with the API's own list of reports. */
export async function homePage(site: Site): Promise<string> {
  const { api, signal, web } = site.stage;
  // The site's server keeps the list for ten seconds, and shows an old one once more while it gets a new one.
  await fetch(web, { signal }).then((answer) => answer.arrayBuffer());
  await sleep(2_000, signal);
  return site.visit({ name: "W1" }, async (page) => {
    const html = await (await site.open(page, "/")).text();
    await settle(page);
    const { items } = await api.get("/v1/reports?limit=60", pageOf(reportItem));

    for (const text of [
      "See what a token can actually be sold for.",
      "Market cap assumes everyone sells at the last price. Kireal works out what the pools would really pay.",
      "Read every pool at one block Kireal finds the token's Uniswap v3 and v4 pools and copies their state, from two separate sources if both answer.",
      "Set aside what can't be sold Burned tokens, tokens already in the pools, and locked tokens that haven't vested don't count.",
      "Sell it, step by step Two engines run the same integer math as Uniswap's contracts, down to the last unit.",
      "Check it against the chain Uniswap's own quoter prices the same sale at the same block.",
    ]) {
      await says(page, text);
    }
    equal(await page.getByRole("heading", { level: 1 }).count(), 1, "the number of main headings");
    await page.getByRole("combobox", { name: PROMPT }).waitFor();
    await page.getByRole("button", { name: "Read the pools" }).waitFor();
    equal(await page.getByRole("button", { name: /wallet/i }).count(), 0, "buttons for a wallet on the first page");

    const table = page.getByRole("table", { name: "Recent reports" });
    const picture = page.locator("main").getByRole("img");
    if (items.length === 0) {
      equal(await table.count(), 0, "tables of recent reports before there is one");
      equal(await picture.getAttribute("aria-label"), PICTURE, "the picture before there is a report");
      return "no report exists yet, and the page explains itself without one";
    }

    const rows = await table.getByRole("row").all();
    const shown = await Promise.all(rows.slice(1).map(readRow));
    const first = items.findIndex(({ hash }) => shown[0]?.href === `/r/${hash}`);
    ensure(first >= 0, `The first of the recent reports is ${shown[0]?.href}, and the newest one is ${items[0]?.hash}`);
    const missed = items.slice(0, first);
    const old = missed.find(({ createdAt }) => Date.now() / 1_000 - createdAt > 60);
    ensure(!old, `The recent reports don't have ${old?.hash}, which is more than a minute old`);
    equal(shown, items.slice(first, first + 10).map(expectedRow), "the recent reports");

    const best = items
      .slice(first)
      .find(({ chainCheck, exitFull, face }) => chainCheck === "match" && exitFull !== null && face !== "0");
    equal(await picture.getAttribute("aria-label"), best ? labelOf(best) : PICTURE, "what the picture says");
    if (best) {
      const link = page.locator("figure").getByRole("link");
      equal(await textOf(link), captionOf(best), "the line below the picture");
      equal(await link.getAttribute("href"), `/r/${best.hash}`, "where the picture leads");
      ensure(html.includes(`/r/${best.hash}`), "The server sends the first page without its reports");
    }
    return `${shown.length} recent reports, and the picture of block ${best?.blockNumber}`;
  });
}

async function readRow(row: ReturnType<Page["getByRole"]>) {
  const [symbol, face, exit, ratio] = await Promise.all((await row.getByRole("cell").all()).map(textOf));
  return { href: await row.getByRole("link").getAttribute("href"), symbol, face, exit, ratio };
}
function expectedRow({ hash, token, quote, face, exitFull }: ReportItem) {
  const unit = assetOf(quote);
  return {
    href: `/r/${hash}`,
    symbol: token.symbol ?? "tokens",
    face: amountText(face, unit),
    exit: exitFull === null ? "Not quoted" : amountText(exitFull, unit),
    ratio: exitFull === null ? "" : (ratioText(exitFull, face) ?? ""),
  };
}
function labelOf({ token, quote, sellable, face, exitFull }: ReportItem): string {
  const [unit, exit] = [assetOf(quote), exitFull ?? "0"];
  return (
    `If all ${amountText(sellable, token)} that can be sold went to the pools now, sellers would get ` +
    `${amountText(exit, unit)}. That's ${ratioText(exit, face)} of its ${amountText(face, unit)} face value.`
  );
}
const captionOf = ({ token, blockNumber, blockTime }: ReportItem) =>
  `${token.symbol ?? "tokens"} at block ${count(blockNumber)}, ${momentText(blockTime)}`;

/** W2. By address and by symbol, on the first page and in the header, and when there is nothing to find. */
export async function search(site: Site, { address, symbol }: ReportItem["token"]): Promise<string> {
  const arrives = async (page: Page, at: string) => {
    await page.waitForURL(`${site.stage.web}/t/${at}`);
    await until(`The heading of ${at}`, async () => (await page.getByRole("heading", { level: 1 }).count()) === 1);
  };
  const upper = `0x${address.slice(2).toUpperCase()}`;
  await site.visit({ name: "W2-address" }, async (page) => {
    await site.open(page, "/");
    const field = page.getByRole("combobox", { name: PROMPT });
    await field.fill(` ${upper} `);
    await page.getByRole("button", { name: "Read the pools" }).click();
    await arrives(page, address);
    ensure((await textOf(page.getByRole("heading", { level: 1 }))).startsWith(symbol ?? "Token"), "Another token");
  });

  const found = await site.visit({ name: "W2-symbol" }, async (page) => {
    await site.open(page, "/docs");
    const field = page.getByRole("combobox", { name: PROMPT });
    const answer = page.waitForResponse((response) => response.url().includes("/v1/search"));
    // Letter by letter, as people type. Only the whole word may be looked up.
    await field.pressSequentially(symbol ?? address, { delay: 40 });
    const { items } = pageOf(tokenRef).parse(await (await answer).json());
    ensure(items.length > 0, `Nothing was found for ${symbol ?? address}`);
    const options = page.getByRole("listbox", { name: "Tokens" }).getByRole("option");
    await options.first().waitFor();
    equal(
      await Promise.all((await options.all()).map(textOf)),
      items.map((token) =>
        [token.symbol ?? "No symbol", token.name, shortHex(token.address)].filter(Boolean).join(" "),
      ),
      "the tokens that were found",
    );
    await says(page.locator("header"), "Anyone can give a token any name, so compare the address.");
    await field.press("ArrowDown");
    equal(await options.first().getAttribute("aria-selected"), "true", "the first token after the arrow key");
    await field.press("Enter");
    await arrives(page, items[0]?.address ?? "");
    return items.length;
  });

  await site.visit({ name: "W2-nothing" }, async (page) => {
    await site.open(page, "/");
    const field = page.getByRole("combobox", { name: PROMPT });
    await field.fill("no token has this name");
    await says(page, "No token found. Try its address.");
    await field.fill("0x00000000000000000000000000000000c0ffee01");
    await says(page, "There's no token at this address.");
    await field.press("Escape");
    equal(await field.getAttribute("aria-expanded"), "false", "whether the list is open after Escape");
  });
  return `found by its address, and one of ${found} by the symbol ${symbol}`;
}
