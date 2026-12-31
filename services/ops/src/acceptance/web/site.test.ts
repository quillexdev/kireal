import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Site } from "./site.ts";
import type { Stage } from "./stage.ts";

const { launch } = vi.hoisted(() => ({ launch: vi.fn() }));
vi.mock("@playwright/test", () => ({ chromium: { launch } }));

const LOST = "The browser didn't open a page within 60 seconds, so it was closed";
/** A browser that opens only so many pages. The next ones never come, until it's closed. */
function browserWith(pages: number) {
  let [left, isClosed] = [pages, false];
  const waiting = new Set<(error: Error) => void>();
  const nothing = async () => {};
  const closed = new Error("Target page, context or browser has been closed");
  const newContext = async () => {
    if (isClosed) throw closed;
    const context = {
      on: () => {},
      exposeBinding: nothing,
      addInitScript: nothing,
      unrouteAll: nothing,
      close: nothing,
      newPage: () => {
        const page = { context: () => context, screenshot: nothing };
        return left-- > 0 ? Promise.resolve(page) : new Promise((_, fail) => waiting.add(fail));
      },
    };
    return context;
  };
  const close = async () => {
    isClosed = true;
    for (const fail of waiting) fail(closed);
  };
  return { newContext, close };
}
const siteWith = (pages: number) => {
  launch.mockResolvedValue(browserWith(pages));
  return Site.open({ pictures: tmpdir(), signal: new AbortController().signal } as Stage);
};
const messageOf = ({ message }: Error) => message;

beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(() => void vi.useRealTimers());

describe("a visit in a browser that opens no more pages", () => {
  it("fails after a minute, and so does everything that waits for its place", async () => {
    const site = await siteWith(0);
    const look = vi.fn(async () => "seen");
    // More than may run at once.
    const visits = Array.from({ length: 6 }, (_, i) => site.visit({ name: `${i}` }, look).catch(messageOf));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await Promise.all(visits)).toEqual(Array(6).fill(LOST));
    expect(look).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("also fails if only a second page doesn't come, such as the one that axe needs", async () => {
    const site = await siteWith(1);
    const visit = site.visit({ name: "look" }, (page) => page.context().newPage()).catch(messageOf);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await visit).toBe(LOST);
  });

  it("isn't disturbed as long as its pages come", async () => {
    const site = await siteWith(2);
    const visit = site.visit({ name: "look" }, async (page) => {
      await page.context().newPage();
      await new Promise((next) => setTimeout(next, 90_000));
      return "seen";
    });
    await vi.advanceTimersByTimeAsync(90_000);
    expect(await visit).toBe("seen");
  });
});
