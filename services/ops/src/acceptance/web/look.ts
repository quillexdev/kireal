/// <reference lib="dom" />
import type { AxeBuilder } from "@axe-core/playwright";
import type { Place } from "./pages.ts";
import { holdStill, type Site, settle, THEMES, type Theme, WIDTHS, type Width } from "./site.ts";

/** What was wrong with one page, seen at every width and in both themes. */
export interface Look {
  readonly access: readonly string[];
  readonly touch: readonly string[];
  readonly layout: readonly string[];
}

const LEVELS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"];
/** docs/09 section 11, in CSS pixels. A link may be as narrow as a short word, but not narrower than WCAG allows. */
const TARGET = { height: 44, width: 44, word: 24 } as const;

/** Runs in the page. What is wider than the window, texts that end where their box does, and words in two parts. */
function findOverflow(): string[] {
  const { clientWidth, scrollWidth } = document.documentElement;
  const nameOf = (element: Element) => {
    const text = (element.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
    return `<${element.tagName.toLowerCase()} class="${(element.getAttribute("class") ?? "").slice(0, 60)}"> "${text}"`;
  };
  /** Whether some box around it scrolls or cuts by itself. */
  const isInside = (element: Element): boolean => {
    for (let box = element.parentElement; box && box !== document.documentElement; box = box.parentElement) {
      if (getComputedStyle(box).overflowX !== "visible") return true;
    }
    return false;
  };
  const wide: string[] = [];
  const cut: string[] = [];
  for (const element of document.body.querySelectorAll("*")) {
    const { left, right, width, height } = element.getBoundingClientRect();
    if (width === 0 || height === 0 || !element.checkVisibility()) continue;
    if ((right > clientWidth + 1 || left < -1) && !isInside(element)) wide.push(nameOf(element));
    const { overflowX, textOverflow } = getComputedStyle(element);
    const isCut = element.scrollWidth > element.clientWidth + 1 && ["hidden", "clip"].includes(overflowX);
    // One pixel is how texts are hidden that only a screen reader should find.
    if (isCut && element.clientWidth > 1 && textOverflow !== "ellipsis" && element.textContent)
      cut.push(nameOf(element));
  }
  /** The first word that goes on in the next line. Hashes and long names of tokens may do that, but no English word. */
  const findBroken = (): string | null => {
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let text = texts.nextNode(); text; text = texts.nextNode()) {
      if (!text.parentElement?.checkVisibility()) continue;
      for (const { 0: word, index } of (text.nodeValue ?? "").matchAll(
        /(?<![\p{L}\d])\p{Lu}?\p{Ll}{2,13}(?![\p{L}\d])/gu,
      )) {
        range.setStart(text, index);
        range.setEnd(text, index + word.length);
        if (new Set([...range.getClientRects()].map(({ top }) => top)).size > 1) return word;
      }
    }
    return null;
  };
  const broken = findBroken();
  return [
    ...(scrollWidth > clientWidth ? [`scrolls sideways, ${scrollWidth} px in a window of ${clientWidth} px`] : []),
    // The innermost one is the reason for all the others.
    ...(wide.length > 0 ? [`${wide.at(-1)} sticks out`] : []),
    ...(cut.length > 0 ? [`${cut.at(-1)} is cut off`] : []),
    ...(broken === null ? [] : [`the word "${broken}" is broken in the middle`]),
  ];
}

/**
 * Runs in the page. What is too small for a finger. A link in a line of text can't be higher than the line, and axe
 * already makes sure that such links are far enough apart.
 */
function findSmallTargets(least: typeof TARGET): string[] {
  const small = new Set<string>();
  for (const target of document.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, summary")) {
    const isWord = target.matches("a") && (target.textContent ?? "").trim() !== "";
    if (isWord && getComputedStyle(target).display === "inline") continue;
    if (target.tabIndex < 0 || !target.checkVisibility()) continue;
    // A label takes a touch for its field.
    const place = target.closest("label") ?? target;
    place.scrollIntoView({ block: "center", inline: "center" });
    const { left, top, width, height } = place.getBoundingClientRect();
    // One pixel is how things are hidden that only a screen reader or the keyboard should find.
    if (width <= 1 || height <= 1) continue;
    /** Whether a touch this far from its middle still reaches it. Something larger around it may belong to it. */
    const takes = (dx: number, dy: number) => {
      const hit = document.elementFromPoint(left + width / 2 + dx, top + height / 2 + dy);
      return hit !== null && (place.contains(hit) || hit.closest("a, button, label") === place);
    };
    // The line around a field takes one pixel on each side.
    const reaches = (size: number, needed: number, touch: (distance: number) => boolean) =>
      size >= needed - 2 || (touch(1 - needed / 2) && touch(needed / 2 - 1));
    const isWide = reaches(width, isWord ? least.word : least.width, (distance) => takes(distance, 0));
    const isHigh = reaches(height, least.height, (distance) => takes(0, distance));
    if (isWide && isHigh) continue;
    const words = target.getAttribute("aria-label") ?? place.textContent ?? "";
    const name = `${target.tagName.toLowerCase()} "${words.replace(/\s+/g, " ").trim().slice(0, 40)}"`;
    small.add(`${name} is ${Math.round(width)} by ${Math.round(height)} px`);
  }
  scrollTo(0, 0);
  return [...small];
}

type Violation = Awaited<ReturnType<AxeBuilder["analyze"]>>["violations"][number];
const isGrave = ({ impact }: Violation) => impact === "serious" || impact === "critical";
const describe = ({ id, nodes }: Violation) => {
  const [first] = nodes;
  const why = first?.failureSummary?.split("\n").slice(1, 3).join(" ").trim() ?? "";
  return `${id} at ${first?.target.join(" ")}${nodes.length > 1 ? ` and ${nodes.length - 1} more` : ""}: ${why}`;
};

/** Opens a page at every width, looks at it in both themes, and keeps the pictures. */
export async function lookAt(site: Site, { name, path, status }: Place): Promise<Look> {
  const { AxeBuilder: Axe } = await import("@axe-core/playwright");
  const access = new Set<string>();
  const touch = new Set<string>();
  const layout = new Set<string>();
  const look = (width: Width) =>
    site.visit(
      { name: `look-${name}-${width}`, width, signed: true, ...(status === 404 && { allow: /404/ }) },
      async (page) => {
        await site.open(page, path, status);
        await settle(page);
        const see = async (theme: Theme) => {
          const at = `${name} at ${width} px, ${theme}`;
          await page.emulateMedia({ colorScheme: theme });
          await holdStill(page);
          for (const problem of await page.evaluate(findOverflow)) layout.add(`${at}: ${problem}`);
          await site.picture(page, `${name}-${width}-${theme}`);
          const { violations } = await new Axe({ page }).withTags(LEVELS).analyze();
          for (const violation of violations.filter(isGrave)) access.add(`${at}: ${describe(violation)}`);
          const others = violations.filter((violation) => !isGrave(violation)).map(describe);
          if (others.length > 0)
            site.stage.log.info({ page: at, others }, "axe has something to say that isn't serious");
        };
        for (const theme of THEMES) await see(theme);
        if (width === WIDTHS[0]) {
          for (const problem of await page.evaluate(findSmallTargets, TARGET)) touch.add(`${name}: ${problem}`);
        }
      },
    );
  // One after another, because the pages themselves are looked at at the same time.
  for (const width of WIDTHS) {
    await look(width).catch((error: Error) => {
      // Nobody has seen all of this page, so none of the cases may call it fine.
      const problem = `${name} at ${width} px: ${error.message}`;
      access.add(problem);
      layout.add(problem);
      if (width === WIDTHS[0]) touch.add(problem);
    });
  }
  return { access: [...access], touch: [...touch], layout: [...layout] };
}
