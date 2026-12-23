/// <reference lib="dom" />
import type { Place } from "./pages.ts";
import { nothingIn, type Site, settle } from "./site.ts";

/** Runs in a page before its own scripts. Collects what changes step by step instead of at once. */
function watchTransitions(): void {
  const seen: string[] = [];
  Object.assign(window, { __transitions: seen });
  addEventListener("transitionrun", ({ propertyName }) => void seen.push(propertyName), true);
}

/**
 * docs/09 section 8: for somebody who asked for less motion, everything goes straight to its final state. Every visit
 * of these tests asks for that. Even a very short transition is a problem if all elements have one: what an element
 * takes over from the one around it then moves through the page one level after another, such as the colors of a theme.
 */
export async function staysStill(site: Site, places: readonly Place[]): Promise<string> {
  const problems: string[] = [];
  const look = ({ name, path }: Place) =>
    site.visit({ name: `W12-motion-${name}`, signed: true }, async (page) => {
      await page.addInitScript(watchTransitions);
      const expectNone = async (moment: string) => {
        const seen = await page.evaluate(() =>
          (window as unknown as { __transitions: string[] }).__transitions.splice(0),
        );
        if (seen.length === 0) return;
        const properties = [...new Set(seen)].slice(0, 3).join(", ");
        problems.push(`${name} has ${seen.length} transitions ${moment}, such as of ${properties}`);
      };
      await site.open(page, path);
      await settle(page);
      await expectNone("while it opens");
      await page.getByRole("group", { name: "Theme" }).getByText("Dark", { exact: true }).click();
      await settle(page);
      await expectNone("when its theme changes");
    });
  await Promise.all(places.map(look));
  nothingIn(site.stage, problems, "something moves for people who asked for less motion");
  return `${places.length} pages, while they open and when their theme changes`;
}
