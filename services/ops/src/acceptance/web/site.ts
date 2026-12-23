/// <reference lib="dom" />
import { mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import type { Browser, BrowserContext, Locator, Page, Response } from "@playwright/test";
import { ensure } from "../suite.ts";
import type { Stage } from "./stage.ts";
import type { TestWallet } from "./wallet.ts";

export const THEMES = ["light", "dark"] as const;
export type Theme = (typeof THEMES)[number];
/** The widths of docs/09, with the height of a window that usually goes with each. */
const HEIGHTS = { 360: 740, 768: 1024, 1280: 800, 1920: 1080 } as const;
export type Width = keyof typeof HEIGHTS;
export const WIDTHS = [360, 768, 1280, 1920] as const satisfies readonly Width[];

const VISITS_AT_ONCE = 4;
/** A page may wait for a report, but not for longer than this, in seconds. */
const PATIENCE = 20;

export interface Visit {
  /** Names the picture that is kept if the visit fails. */
  readonly name: string;
  readonly width?: Width;
  readonly theme?: Theme;
  readonly wallet?: TestWallet;
  /** Trouble that this visit makes on purpose. Any other trouble fails it. */
  readonly allow?: RegExp;
  /**
   * The API counts the browser's requests as Kireal's own. It gives everybody else 120 a minute, so visits to many
   * pages need this. Playwright then answers the browser's questions about other origins itself, so tests of what the
   * site really does with the API go without it.
   */
  readonly signed?: boolean;
}

/** The website, in a browser that is started once and that all tests share. */
export class Site {
  private free = VISITS_AT_ONCE;
  private readonly queue: (() => void)[] = [];

  private constructor(
    readonly stage: Stage,
    private readonly browser: Browser,
    /** Where Lighthouse finds the same browser. Only this machine can reach it. */
    readonly port: number,
  ) {}

  static async open(stage: Stage): Promise<Site> {
    await mkdir(stage.pictures, { recursive: true });
    const port = await freePort();
    // Loaded here, because no other command of this service needs a browser.
    const { chromium } = await import("@playwright/test");
    const browser = await chromium.launch({ args: [`--remote-debugging-port=${port}`] });
    const site = new Site(stage, browser, port);
    // Whatever a test is waiting for then fails at once.
    stage.signal.addEventListener("abort", () => void site.close(), { once: true });
    return site;
  }
  async close(): Promise<void> {
    await this.browser.close();
  }

  /**
   * Opens a window for somebody who has never been here. The visit fails if `run` does, or if the browser has anything
   * to complain about: an error in the console, a request that failed, or something that the page's policy forbids.
   */
  async visit<T>(visit: Visit, run: (page: Page) => Promise<T>): Promise<T> {
    if (this.free === 0) await new Promise<void>((next) => this.queue.push(next));
    else this.free--;
    try {
      return await this.start(visit, run);
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.free++;
    }
  }

  private async start<T>(
    { name, width = 1280, theme = "light", wallet, allow, signed = false }: Visit,
    run: (page: Page) => Promise<T>,
  ): Promise<T> {
    const { stage } = this;
    const context = await this.browser.newContext({
      viewport: { width, height: HEIGHTS[width] },
      colorScheme: theme,
      reducedMotion: "reduce",
      // Every page says the same to everybody, wherever they are and however they write numbers.
      timezoneId: "Asia/Jakarta",
      locale: "de-DE",
      permissions: ["clipboard-read", "clipboard-write"],
    });
    const trouble = await watch(context);
    const complaints = () => [...trouble].filter((text) => !allow?.test(text)).slice(0, 6);
    try {
      if (wallet) await wallet.addTo(context);
      if (signed) {
        await context.route(`${stage.apiUrl}/**`, async (route) => {
          const request = route.request();
          const headers = { ...request.headers(), ...stage.pass(request.method(), request.url()) };
          await route.continue({ headers });
        });
      }
      const page = await context.newPage();
      try {
        const result = await run(page);
        ensure(complaints().length === 0, `The browser had something to complain about: ${complaints().join(" | ")}`);
        return result;
      } catch (error) {
        await page.screenshot({ path: join(stage.pictures, `failed-${name}.png`), fullPage: true }).catch(() => {});
        // Often it's the reason for everything else.
        const more = complaints();
        if (!(error instanceof Error) || more.length === 0 || error.message.includes(more[0] as string)) throw error;
        throw new Error(`${error.message}. The browser also said: ${more.join(" | ")}`, { cause: error });
      }
    } finally {
      await context.unrouteAll({ behavior: "ignoreErrors" }).catch(() => {});
      await context.close().catch(() => {});
    }
  }

  /** Opens a path of the site, and fails if the server answers with another status. */
  async open(page: Page, path: string, status = 200): Promise<Response> {
    const response = await page.goto(this.stage.web + path, { timeout: 45_000 });
    ensure(response?.status() === status, `${path} answered ${response?.status()} instead of ${status}`);
    // A page stays hidden until it has its font. Before that, its texts can't be read.
    await page.locator("main").waitFor();
    await holdStill(page);
    return response as Response;
  }
  /** Keeps a picture of the whole page. */
  async picture(page: Page, name: string): Promise<void> {
    await page.screenshot({ path: join(this.stage.pictures, `${name}.png`), fullPage: true });
  }
}

/** Collects everything that goes wrong in the pages of a visitor, whether somebody would see it or not. */
async function watch(context: BrowserContext): Promise<ReadonlySet<string>> {
  const trouble = new Set<string>();
  const add = (text: string) => void trouble.add(text.replace(/\s+/g, " ").slice(0, 300));
  context.on("console", (message) => message.type() === "error" && add(`console: ${message.text()}`));
  context.on("weberror", (error) => add(`exception: ${error.error().stack ?? error.error().message}`));
  context.on("response", (response) => {
    if (response.status() >= 400) add(`${response.request().method()} ${response.url()} gave ${response.status()}`);
  });
  context.on("requestfailed", (request) => {
    const reason = request.failure()?.errorText ?? "no reason";
    // A page may give up on a request that it no longer needs.
    if (reason !== "net::ERR_ABORTED") add(`${request.method()} ${request.url()} failed: ${reason}`);
  });
  await context.exposeBinding("__violation", (_, text: string) => add(`content security policy: ${text}`));
  await context.addInitScript(() => {
    const report = (window as unknown as { __violation: (text: string) => void }).__violation;
    addEventListener("securitypolicyviolation", ({ effectiveDirective, blockedURI }) =>
      report(`${effectiveDirective} blocked ${blockedURI}`),
    );
  });
  return trouble;
}

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer().on("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => done(typeof address === "object" && address ? address.port : 0));
    });
  });
}

/**
 * Asks again and again until there is an answer, with a pause in between. `what` completes "… didn't happen within 20
 * seconds". Both times are in seconds.
 */
export async function until<T>(
  what: string,
  ask: () => Promise<T | null | undefined | false>,
  seconds = PATIENCE,
  pause = 0.1,
): Promise<T> {
  const end = Date.now() + seconds * 1_000;
  for (;;) {
    const answer = await ask();
    if (answer !== null && answer !== undefined && answer !== false) return answer;
    ensure(Date.now() < end, `${what} didn't happen within ${seconds} seconds`);
    await new Promise((next) => setTimeout(next, pause * 1_000));
  }
}

const plain = (text: string) => text.replace(/\s+/g, " ").trim();
/** What somebody reads there. */
export const textOf = async (place: Locator) => plain(await place.innerText());

/** Waits until a part of the page says something, letter by letter. A page means everything in it but the frame. */
export async function says(place: Page | Locator, text: string, seconds = PATIENCE): Promise<void> {
  const part = "goto" in place ? place.locator("main") : place;
  let said = "";
  const end = Date.now() + seconds * 1_000;
  while (!said.includes(text)) {
    ensure(Date.now() < end, `The page doesn't say "${text}". It says "${said.slice(0, 400)}"`);
    if (said) await new Promise((next) => setTimeout(next, 100));
    said = (await textOf(part)) || " ";
  }
}

/** Waits until nothing on a page moves or changes its color any more. */
export const holdStill = (page: Page) =>
  until("The end of all movement", () =>
    page.evaluate(() => document.getAnimations().every(({ playState }) => playState !== "running")),
  );

/** Waits until a page has loaded everything that it loads by itself, and nothing on it is still working. */
export async function settle(page: Page): Promise<void> {
  await page.waitForLoadState("networkidle", { timeout: 90_000 });
  await until("The end of loading", async () => (await page.locator(".working").count()) === 0, 60);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await holdStill(page);
}

/** Fails with everything that was found. The log has the parts that don't fit into a result. */
export function nothingIn({ log }: Stage, problems: readonly string[], what: string): void {
  if (problems.length > 0) log.error({ problems }, what);
  ensure(problems.length === 0, `${problems.length} times ${what}: ${problems.join(" | ")}`);
}
