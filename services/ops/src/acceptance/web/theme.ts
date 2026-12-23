/// <reference lib="dom" />
import type { Page } from "@playwright/test";
import { ensure, equal } from "../suite.ts";
import type { Place } from "./pages.ts";
import { holdStill, nothingIn, type Site, settle } from "./site.ts";

type Colors = readonly (readonly [text: string, color: string])[];

/** Runs in the page. Every text that can be seen, with its color. */
function textColors(): [string, string][] {
  const found: [string, string][] = [];
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let text = texts.nextNode(); text; text = texts.nextNode()) {
    const words = (text.nodeValue ?? "").replace(/\s+/g, " ").trim();
    const place = text.parentElement;
    if (words === "" || !place?.checkVisibility()) continue;
    const { color, fill } = getComputedStyle(place);
    found.push([words, place instanceof SVGElement ? fill : color]);
  }
  return found;
}

/** Texts that have another color than the same words on a page that was opened in this theme. */
function strays(changed: Colors, opened: Colors): string[] {
  const right = new Map<string, Set<string>>();
  for (const [text, color] of opened) right.set(text, (right.get(text) ?? new Set()).add(color));
  // Words that say how old something is may be on one of the two pages only.
  return changed.flatMap(([text, color]) => (right.get(text)?.has(color) === false ? [text] : []));
}

const choiceOf = (page: Page) => page.getByRole("group", { name: "Theme" });

/** The choice in the footer reaches every text, the next page still has it, and "System" takes it back. */
export async function chosenTheme(site: Site, places: readonly Place[]): Promise<string> {
  const problems: string[] = [];
  const look = ({ name, path }: Place) =>
    site.visit({ name: `W12-theme-${name}`, signed: true }, async (page) => {
      const open = async (): Promise<Colors> => {
        await site.open(page, path);
        await settle(page);
        return page.evaluate(textColors);
      };
      const choose = async (theme: "Dark" | "System"): Promise<Colors> => {
        await choiceOf(page).getByText(theme, { exact: true }).click();
        await holdStill(page);
        return page.evaluate(textColors);
      };
      const compare = (theme: string, changed: Colors, opened: Colors) => {
        const wrong = strays(changed, opened);
        const some = wrong.slice(0, 4).map((text) => `"${text.slice(0, 30)}"`);
        if (wrong.length > 0) {
          problems.push(`${name}: "${theme}" doesn't reach ${wrong.length} texts, such as ${some.join(", ")}`);
        }
      };
      const light = await open();
      const changed = await choose("Dark");
      const dark = await open();
      ensure(strays(light, dark).length > 0, `${name} isn't dark when it's opened again after "Dark" was chosen`);
      equal(await choiceOf(page).getByLabel("Dark").isChecked(), true, "whether the next page knows the choice");
      compare("Dark", changed, dark);
      compare("System", await choose("System"), light);
      return light.length;
    });
  const counts = await Promise.all(places.map(look));
  nothingIn(site.stage, problems, "a chosen theme doesn't reach every text");
  return `${counts.reduce((sum, count) => sum + count)} texts on ${counts.length} pages, there and back`;
}
