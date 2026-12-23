import type { Hex } from "@kireal/engine";
import type { OpsContext } from "../../context.ts";
import { ensure } from "../suite.ts";
import { stageOf } from "./ops.ts";
import { seeEverything } from "./preview.ts";
import { Site, textOf } from "./site.ts";
import { section } from "./token.ts";

/** Computes reports again in a browser, as any visitor can. It works before the website is open. */
export async function recomputeInBrowser(context: OpsContext, hashes: readonly Hex[]): Promise<string> {
  const { env } = context;
  const site = await Site.open(stageOf(context));
  const different: Hex[] = [];
  try {
    await Promise.all(
      hashes.map((hash) =>
        site.visit({ name: `V5-${hash.slice(2, 10)}` }, async (page) => {
          await seeEverything(page, env.WEB_URL, env.PREVIEW_SECRET);
          await site.open(page, `/r/${hash}`);
          await page.getByRole("button", { name: "Recompute", exact: true }).click();
          const outcome = section(page, "About this report").getByRole("status").filter({ hasText: "Published" });
          await outcome.waitFor({ timeout: 90_000 });
          if (!(await textOf(outcome)).startsWith("Match ")) different.push(hash);
        }),
      ),
    );
  } finally {
    await site.close();
  }
  ensure(different.length === 0, `The browser computes something else for ${different.join(", ")}`);
  return `The browser and this service computed all ${hashes.length} of them again, with the same hashes`;
}
