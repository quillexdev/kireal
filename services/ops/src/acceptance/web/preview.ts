import { PREVIEW_COOKIE, previewToken } from "@kireal/service-shared/signature";
import type { Page } from "@playwright/test";

const VALID_SECONDS = 1_800;

/** Shows this visitor everything on the website, also what is still closed for everybody else. */
export async function seeEverything(page: Page, web: string, secret: string | undefined): Promise<void> {
  if (!secret) throw new Error("PREVIEW_SECRET is missing");
  const value = previewToken(secret, Math.floor(Date.now() / 1_000) + VALID_SECONDS);
  await page.context().addCookies([{ name: PREVIEW_COOKIE, value, url: web }]);
}
