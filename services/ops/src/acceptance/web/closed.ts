/// <reference lib="dom" />
import type { Report } from "@kireal/api/schemas";
import type { Page } from "@playwright/test";
import { z } from "zod";
import { equal } from "../suite.ts";
import type { Place } from "./pages.ts";
import { type Site, says, settle, textOf, until } from "./site.ts";
import { intercept, section } from "./token.ts";

/** Only what these tests read or change. The rest is passed on as it came. */
const configSchema = z.looseObject({ siteOpen: z.boolean(), contractsReady: z.boolean(), locksOpen: z.boolean() });
type Config = z.output<typeof configSchema>;

const NOT_LIVE = "Locks aren't live on this network yet.";
/** How long a page may take to notice that something has opened, in seconds. */
const NOTICE = 60;
const CLOSED = { contractsReady: false, locksOpen: false } as const;
const OPEN = { siteOpen: true, contractsReady: true, locksOpen: true } as const;

export const readConfig = ({ stage: { api } }: Site): Promise<Config> => api.get("/v1/config", configSchema);

/**
 * W15. As long as the locks are closed, the site doesn't offer anything that needs a contract. As soon as they open,
 * the same pages do, without being loaded again. The browser's own request for the configuration gets the answers from
 * here, so nothing changes for anybody else.
 */
export async function opensByItself(site: Site, { hash }: Report): Promise<string> {
  const real = await readConfig(site);
  const anchorButton = (page: Page) =>
    section(page, "About this report").getByRole("button", { name: "Anchor on chain" });
  const anchoring: States = {
    closed: async (page) => {
      await section(page, "About this report").getByRole("button", { name: "Recompute" }).waitFor();
      await until("The end of the button to anchor", async () => (await anchorButton(page).count()) === 0, NOTICE);
      equal(await page.getByRole("button", { name: /wallet/i }).count(), 0, "buttons for a wallet");
      // The footer comes from the server, which only leaves the contracts out if they really don't exist.
      const footer = await textOf(page.locator("footer"));
      equal(footer.includes("contract"), real.contractsReady, "whether the footer has contracts");
    },
    open: async (page) =>
      void (await until("The button to anchor", async () => (await anchorButton(page).count()) === 1, NOTICE)),
  };
  const locks: States = {
    closed: async (page) => {
      await says(page, NOT_LIVE, NOTICE);
      equal(await page.locator("main").getByRole("button").count(), 0, "buttons on the closed page");
      equal(await page.getByRole("button", { name: /wallet/i }).count(), 0, "buttons for a wallet");
    },
    open: async (page) => {
      const isClosed = async () => (await textOf(page.locator("main"))).includes(NOT_LIVE);
      await until("The end of the closed page", async () => !(await isClosed()), NOTICE);
      equal(await page.getByRole("heading", { level: 1 }).count(), 1, "the number of main headings");
    },
  };
  const waited = await Promise.all([
    watchOpening(site, real, { name: "report", path: `/r/${hash}` }, anchoring),
    watchOpening(site, real, { name: "locks", path: "/locks" }, locks),
    watchOpening(site, real, { name: "locks-new", path: "/locks/new" }, locks),
  ]);
  return `the pages opened ${waited.join(", ")} seconds after the contracts`;
}

interface States {
  readonly closed: (page: Page) => Promise<void>;
  readonly open: (page: Page) => Promise<void>;
}
/** Shows a page while everything is closed, opens it, and returns how many seconds the page took to notice. */
function watchOpening(site: Site, real: Config, { name, path }: Place, states: States): Promise<number> {
  return site.visit({ name: `W15-${name}` }, async (page) => {
    let config: Config = { ...real, ...CLOSED };
    await intercept(page, "/v1/config", (route) => route.fulfill({ json: config }));
    await site.open(page, path);
    await settle(page);
    await page.evaluate(() => document.documentElement.setAttribute("data-same-page", "yes"));
    await states.closed(page);
    await site.picture(page, `closed-${name}`);

    config = { ...real, ...OPEN };
    const started = Date.now();
    await states.open(page);
    const seconds = Math.round((Date.now() - started) / 1_000);
    equal(await page.locator("html").getAttribute("data-same-page"), "yes", "whether it's still the same page");
    return seconds;
  });
}
