/// <reference lib="dom" />
import type { Report } from "@kireal/api/schemas";
import type { Page } from "@playwright/test";
import { ensure, equal } from "../suite.ts";
import { type Site, says, settle, textOf } from "./site.ts";
import { section } from "./token.ts";

/** One place where the focus can be, and what is wrong with it there. */
interface Stop {
  readonly name: string;
  readonly problem: string | null;
}

/** Runs in the page. Says where the focus is, and whether somebody would see it. Null on nothing at all. */
function lookAtFocus(): Stop | null {
  const element = document.activeElement as HTMLElement | null;
  if (!element || element === document.body) return null;
  const words = element.getAttribute("aria-label") ?? element.textContent ?? "";
  const label = (element as HTMLInputElement).labels?.[0]?.textContent ?? "";
  const kind = element.tagName.toLowerCase();
  const name = `${kind} "${(words || label || element.id).replace(/\s+/g, " ").trim().slice(0, 60)}"`;
  if (element.tabIndex > 0) return { name, problem: "has its own place in the order" };
  // A radio button may leave its outline to the label around it, and a field to the box that it stands in.
  let box: HTMLElement | null = element;
  for (let level = 0; box && level < 4; level++, box = box.parentElement) {
    const { outlineStyle, outlineWidth } = getComputedStyle(box);
    if (outlineStyle !== "none" && Number.parseFloat(outlineWidth) >= 2) break;
  }
  if (!box || box === document.body) return { name, problem: "doesn't show the focus" };
  const { top, bottom, left, right, width, height } = box.getBoundingClientRect();
  if (width === 0 || height === 0) return { name, problem: "can't be seen" };
  const isInView = bottom > 0 && right > 0 && top < innerHeight && left < innerWidth;
  return { name, problem: isInView ? null : "is outside of the window" };
}

/** Runs in the page. Counts what a visitor can use there, with one place for each group of radio buttons. */
function countControls(): number {
  const groups = new Set<string>();
  const controls = [
    ...document.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, summary, [tabindex]"),
  ];
  return controls.filter((control) => {
    if (control.tabIndex < 0 || control.matches(":disabled, [inert] *") || !control.checkVisibility()) return false;
    if (!(control instanceof HTMLInputElement) || control.type !== "radio") return true;
    if (groups.has(control.name)) return false;
    return groups.add(control.name) !== undefined;
  }).length;
}

/** Walks through a page with the Tab key alone. Fails if it can't reach everything, or if it gets lost on the way. */
export async function tabThrough(page: Page): Promise<number> {
  const controls = await page.evaluate(countControls);
  const stops: Stop[] = [];
  // From here the first Tab leads to the start of the page.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (;;) {
    await page.keyboard.press("Tab");
    const stop = await page.evaluate(lookAtFocus);
    if (!stop) break;
    stops.push(stop);
    ensure(stops.length <= controls, `The focus doesn't get out of ${stop.name}`);
  }
  const problems = stops.filter(({ problem }) => problem).map(({ name, problem }) => `${name} ${problem}`);
  ensure(problems.length === 0, `With the keyboard, ${problems.join(", and ")}`);
  equal(stops.length, controls, `what the Tab key reaches, up to ${stops.at(-1)?.name}`);
  return stops.length;
}

/** Presses Tab until something has the focus that has this name. */
async function tabTo(page: Page, name: string): Promise<void> {
  const start = await page.evaluate(lookAtFocus);
  for (let stop = start, first = true; ; first = false) {
    if (!first && stop?.name.includes(`"${name}`)) return;
    await page.keyboard.press("Tab");
    stop = await page.evaluate(lookAtFocus);
    ensure(stop !== null, `The Tab key doesn't lead from ${start?.name ?? "the top"} to "${name}"`);
  }
}

/** W14, for the page of a report. A mouse isn't used at all. */
export async function reportByKeyboard(site: Site, { hash }: Report): Promise<string> {
  return site.visit({ name: "W14" }, async (page) => {
    await site.open(page, `/r/${hash}`);
    await settle(page);
    const stops = await tabThrough(page);

    // The first link skips the header.
    await page.reload();
    await settle(page);
    await tabTo(page, "Skip to content");
    await page.keyboard.press("Enter");
    equal(await page.evaluate(() => document.activeElement?.id), "main", "where the first link leads");
    await page.keyboard.press("Tab");
    const inMain = await page.evaluate(() => document.querySelector("main")?.contains(document.activeElement));
    equal(inMain, true, "whether the focus goes on from there");

    const slider = page.getByRole("slider", { name: "Sale size", exact: true });
    const position = async (key: string) => {
      await page.keyboard.press(key);
      return slider.inputValue();
    };
    await slider.focus();
    const moves = [];
    for (const key of ["Home", "ArrowRight", "ArrowUp", "ArrowLeft", "End", "ArrowDown"])
      moves.push(await position(key));
    equal(moves, ["0", "1", "2", "1", "7", "6"], "where Home, the arrow keys and End lead");
    const words = (await slider.getAttribute("aria-valuetext")) ?? "";
    equal(
      await page.locator("main").getByRole("img").first().getAttribute("aria-label"),
      words,
      "the picture next to the slider",
    );

    await tabTo(page, "Show as a table");
    await page.keyboard.press("Enter");
    await section(page, "Exit curve").getByRole("table").waitFor();

    await tabTo(page, "Recompute");
    await page.keyboard.press("Enter");
    const about = section(page, "About this report");
    await says(
      about.getByRole("status").filter({ hasText: "Published" }),
      "Your browser computed the same report, byte for byte.",
    );

    const anchor = about.getByRole("button", { name: "Anchor on chain" });
    if ((await anchor.count()) === 0) return `${stops} stops, and nothing to anchor yet`;
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    const connect = about.getByRole("button", { name: "Connect wallet" });
    await connect.waitFor();
    await tabTo(page, "Connect wallet");
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Connect wallet" });
    await dialog.waitFor();
    ensure((await textOf(dialog)).includes("No wallet found."), "The dialog doesn't say that there is no wallet");
    for (let i = 0; i < 4; i++) {
      // The browser's own buttons come after the last one of a dialog, and then the first one again.
      const outside = await page.evaluate(() => {
        const focused = document.activeElement;
        return focused !== document.body && !focused?.closest("dialog, [role=dialog]");
      });
      ensure(!outside, "The focus leaves the dialog while it's open");
      await page.keyboard.press("Tab");
    }
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    const back = await connect.evaluate((button) => button === document.activeElement);
    ensure(back, "After the dialog, the focus isn't on the button that opened it");
    return `${stops} stops, and a report that can be explored, computed again and anchored`;
  });
}
