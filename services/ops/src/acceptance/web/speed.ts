/// <reference lib="dom" />
import { gzipSync } from "node:zlib";
import type { Report } from "@kireal/api/schemas";
import type { Page } from "@playwright/test";
import { ensure } from "../suite.ts";
import type { Place } from "./pages.ts";
import { recompute } from "./report.ts";
import { type Site, settle } from "./site.ts";
import { section } from "./token.ts";

// The limits of docs/08 section 13.
const LEAST = { performance: 90, accessibility: 100, "best-practices": 95, seo: 95 } as const;
const LCP_MS = 2_500;
const INP_MS = 200;
const RECOMPUTE_SECONDS = 3;
const CLS = 0.1;
const FIRST_JS = 160 * 1_024;
const RUNS = 3;
/** How much slower than this machine Lighthouse takes a phone to be. */
const PHONE = 4;

interface Measured {
  readonly scores: Readonly<Record<keyof typeof LEAST, number>>;
  readonly lcp: number;
  readonly cls: number;
  /** Audits that failed and that count for the score of search engines. */
  readonly seo: readonly string[];
}

async function measure(site: Site, path: string): Promise<Measured> {
  const { default: lighthouse } = await import("lighthouse");
  const result = await lighthouse(site.stage.web + path, {
    port: site.port,
    output: "json",
    logLevel: "error",
    onlyCategories: Object.keys(LEAST),
  });
  ensure(result !== undefined && !result.lhr.runtimeError, `Lighthouse: ${result?.lhr.runtimeError?.message}`);
  const { categories, audits } = result.lhr;
  const scoreOf = (name: string) => Math.round((categories[name]?.score ?? 0) * 100);
  const numberOf = (name: string) => audits[name]?.numericValue ?? Number.POSITIVE_INFINITY;
  const seo = (categories.seo?.auditRefs ?? []).filter(({ id, weight }) => weight > 0 && audits[id]?.score === 0);
  return {
    scores: {
      performance: scoreOf("performance"),
      accessibility: scoreOf("accessibility"),
      "best-practices": scoreOf("best-practices"),
      seo: scoreOf("seo"),
    },
    lcp: numberOf("largest-contentful-paint"),
    cls: numberOf("cumulative-layout-shift"),
    seo: seo.map(({ id }) => id),
  };
}

const middle = (values: readonly number[]) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

/** W16. Lighthouse takes the site for a phone with a slow connection. Nothing else may run at the same time. */
export async function lighthouses(site: Site, places: readonly Place[]): Promise<string> {
  const problems: string[] = [];
  const seen: string[] = [];
  for (const { name, path } of places) {
    const runs: Measured[] = [];
    for (let run = 0; run < RUNS; run++) runs.push(await measure(site, path));
    const of = (pick: (run: Measured) => number) => middle(runs.map(pick));
    const [lcp, cls] = [of((run) => run.lcp), of((run) => run.cls)];
    const scores = Object.keys(LEAST).map((key) => of(({ scores }) => scores[key as keyof typeof LEAST]));
    for (const [i, [category, least]] of Object.entries(LEAST).entries()) {
      // Rehearsal and staging tell search engines to stay away, on purpose. Everything else has to be right there too.
      if (category === "seo" && site.stage.env !== "production") {
        const others = new Set(runs.flatMap(({ seo }) => seo));
        if (!others.delete("is-crawlable")) problems.push(`${name} doesn't tell search engines to stay away`);
        if (others.size > 0) problems.push(`${name} fails ${[...others].join(" and ")}`);
      } else if ((scores[i] ?? 0) < least) problems.push(`${name} has ${scores[i]} of ${least} for ${category}`);
    }
    if (lcp > LCP_MS) problems.push(`the largest part of ${name} is there after ${Math.round(lcp)} ms`);
    if (cls > CLS) problems.push(`${name} moves by ${cls.toFixed(3)} while it loads`);
    seen.push(`${name} ${scores.join("/")} LCP ${Math.round(lcp)} ms CLS ${cls.toFixed(2)}`);
  }
  site.stage.log.info({ seen, problems }, "what Lighthouse measured");
  ensure(problems.length === 0, `${problems.join(" | ")}. All pages: ${seen.join(", ")}`);
  return seen.join(", ");
}

/** W16: what the browser has to load before a page works, compressed. Browsers skip scripts with `nomodule`. */
export async function firstScripts(site: Site, places: readonly Place[]): Promise<string> {
  const { web, signal } = site.stage;
  const sizes = new Map<string, Promise<number>>();
  const sizeOf = (src: string) => {
    const known = sizes.get(src);
    if (known) return known;
    const size = fetch(new URL(src, web), { signal }).then(async (answer) => {
      ensure(answer.ok, `${src} answered ${answer.status}`);
      return gzipSync(Buffer.from(await answer.arrayBuffer()), { level: 9 }).length;
    });
    sizes.set(src, size);
    return size;
  };
  const pages = await Promise.all(
    places.map(async ({ name, path }) => {
      const html = await (await fetch(web + path, { signal })).text();
      const tags = html.match(/<(script|link)\b[^>]*>/g) ?? [];
      const loads = tags.filter(
        (tag) => !/\bnomodule\b/i.test(tag) && (!tag.startsWith("<link") || /as="script"/.test(tag)),
      );
      const names = loads.flatMap((tag) => /\b(?:src|href)="([^"]+)"/.exec(tag)?.[1] ?? []);
      ensure(names.length > 0, `${name} has no scripts at all`);
      const all = await Promise.all([...new Set(names)].map(sizeOf));
      return { name, bytes: all.reduce((sum, size) => sum + size, 0) };
    }),
  );
  const kilobytes = (bytes: number) => `${(bytes / 1_024).toFixed(1)} KB`;
  const list = pages.toSorted((a, b) => b.bytes - a.bytes).map(({ name, bytes }) => `${name} ${kilobytes(bytes)}`);
  const heavy = pages.filter(({ bytes }) => bytes > FIRST_JS).length;
  ensure(heavy === 0, `${heavy} of ${pages.length} pages need more than ${kilobytes(FIRST_JS)}: ${list.join(", ")}`);
  return list.join(", ");
}

async function slowDown(page: Page): Promise<void> {
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setCPUThrottlingRate", { rate: PHONE });
}

/** W16: how long a slow phone needs to compute a report again. */
export async function recomputesQuickly(site: Site, { hash }: Report): Promise<string> {
  const times: number[] = [];
  for (let run = 0; run < RUNS; run++) {
    const visit = site.visit({ name: "W16-recompute", width: 360 }, async (page) => {
      await site.open(page, `/r/${hash}`);
      await settle(page);
      await slowDown(page);
      const started = performance.now();
      await recompute(page);
      return (performance.now() - started) / 1_000;
    });
    times.push(await visit);
  }
  const seconds = middle(times);
  ensure(seconds <= RECOMPUTE_SECONDS, `It took ${seconds.toFixed(1)} seconds, and may take ${RECOMPUTE_SECONDS}`);
  return `${seconds.toFixed(1)} seconds, on a processor that is ${PHONE} times slower`;
}

/** W16: how long the page of a report needs to answer a key on a slow phone. */
export async function answersQuickly(site: Site, report: Report): Promise<string> {
  const runs: { ms: number; on: string }[] = [];
  for (let run = 0; run < RUNS; run++) runs.push(await slowestAnswer(site, report));
  const ms = middle(runs.map((run) => run.ms));
  const on = runs.find((run) => run.ms === ms)?.on;
  ensure(ms <= INP_MS, `The page needed ${ms} ms to answer "${on}", and may need ${INP_MS} ms`);
  return `at most ${ms} ms, on a processor that is ${PHONE} times slower`;
}

/** Uses the page like somebody in a hurry. The slowest answer counts, as in INP. */
function slowestAnswer(site: Site, { hash }: Report): Promise<{ ms: number; on: string }> {
  return site.visit({ name: "W16-keys", width: 360 }, async (page) => {
    await site.open(page, `/r/${hash}`);
    await settle(page);
    await slowDown(page);
    await page.evaluate(() => {
      const slowest = { ms: 0, on: "" };
      Object.assign(window, { __slowest: slowest });
      const observer = new PerformanceObserver((list) => {
        for (const { duration, name } of list.getEntries()) {
          if (duration > slowest.ms) Object.assign(slowest, { ms: duration, on: name });
        }
      });
      observer.observe({ type: "event", durationThreshold: 16 } as PerformanceObserverInit);
    });
    await page.getByRole("slider", { name: "Sale size", exact: true }).focus();
    for (const key of ["Home", ...Array<string>(7).fill("ArrowRight")]) await page.keyboard.press(key, { delay: 50 });
    const field = page.getByRole("textbox", { name: "Your amount" });
    if ((await field.count()) > 0) await field.pressSequentially("12345.678", { delay: 50 });
    await section(page, "Exit curve").getByText("Show as a table").click();
    // The browser reports an answer after it has been drawn.
    await page.waitForTimeout(500);
    return page.evaluate(() => (window as unknown as { __slowest: { ms: number; on: string } }).__slowest);
  });
}
