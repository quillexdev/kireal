import type { Hex } from "@kireal/engine";
import { formatUnits } from "@kireal/engine/format";
import type { Page } from "@playwright/test";
import { connect } from "./anchor.ts";
import { type Site, until } from "./site.ts";
import { section } from "./token.ts";

// What the canary does on the website before anybody else may (docs/12 section 7). It clicks what everybody clicks.

/** How long a transaction may take, together with everything that the page does around it. */
const PATIENCE = { timeout: 120_000 };

export interface LineToLock {
  readonly token: Hex;
  readonly decimals: number;
  readonly beneficiary: Hex;
  readonly amount: bigint;
  /** In Unix seconds. */
  readonly start: bigint;
  readonly end: bigint;
}

/** Creates one lock from a CSV file. */
export async function createLock(site: Site, page: Page, line: LineToLock): Promise<void> {
  const { token, decimals, beneficiary, amount, start, end } = line;
  await site.open(page, "/locks/new");
  await page.getByLabel("Token address", { exact: true }).fill(token);
  const cells = [beneficiary, formatUnits(amount, decimals), start, "", end, "no"];
  await page.locator('input[type="file"]').setInputFiles({
    name: "locks.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(`beneficiary,amount,start,cliff,end,transferable\n${cells.join(",")}\n`),
  });
  await page.getByRole("checkbox", { name: /nobody can cancel, change or speed up/ }).check();
  await connect(page);
  const create = section(page, "Create").getByRole("button", { name: "Create 1 lock" });
  const approve = section(page, "Create").getByRole("button", { name: /^Approve / });
  await create.or(approve).waitFor(PATIENCE);
  if (await approve.isVisible()) {
    await approve.click(PATIENCE);
    await create.waitFor(PATIENCE);
  }
  await create.click(PATIENCE);
  await page.getByRole("heading", { level: 1, name: "1 lock exists now" }).waitFor(PATIENCE);
}

/** Releases what a lock can pay, on the lock's own page. */
export async function releaseLock(site: Site, page: Page, id: bigint): Promise<void> {
  const { api } = site.stage;
  await until("The lock in the API", async () => (await api.fetch(`/v1/locks/${id}`)).ok, 60);
  await site.open(page, `/locks/${id}`);
  await connect(page);
  await page
    .locator("main")
    .getByRole("button", { name: /^Release / })
    .click(PATIENCE);
  await page
    .getByRole("status")
    .filter({ hasText: /^Released / })
    .waitFor(PATIENCE);
}

/** Writes the hash of a report into the contract, on the report's page. */
export async function anchorReport(site: Site, page: Page, hash: Hex): Promise<void> {
  await site.open(page, `/r/${hash}`);
  const anchor = section(page, "About this report").getByRole("button", { name: "Anchor on chain" });
  await anchor.click(PATIENCE);
  await connect(page);
  await anchor.click(PATIENCE);
  await page.getByRole("status").filter({ hasText: "Anchored on chain." }).waitFor(PATIENCE);
}
