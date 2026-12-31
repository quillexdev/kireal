import { type Job, type Report, reportSchema, tokenSchema } from "@kireal/api/schemas";
import type { Address, ApiCode } from "@kireal/engine";
import type { Page, Route } from "@playwright/test";
import { ensure, equal } from "../suite.ts";
import { amountText, answerText, assetOf, checkText, count, momentText } from "./expected.ts";
import { type Site, says, textOf, until } from "./site.ts";
import type { Playground } from "./stage.ts";

export const section = (page: Page, name: string | RegExp) => page.getByRole("region", { name });

/** The hash of the report that a page shows, as soon as it shows one. */
async function shownHash(page: Page): Promise<string | undefined> {
  const about = section(page, "About this report");
  await about.waitFor({ timeout: 90_000 });
  return /0x[0-9a-f]{64}/.exec(await textOf(about))?.[0];
}
/** The report that a page shows, as the API has it. */
export const shownReport = async ({ stage }: Site, page: Page): Promise<Report> =>
  stage.api.get(`/v1/reports/${await shownHash(page)}`, reportSchema);

/** Compares what a page says about a report with the report itself. */
export async function showsReport(page: Page, report: Report): Promise<void> {
  const { blockNumber, blockTime, sources, hash, snapshotHash } = report;
  const answer = answerText(report);
  // With what comes next, so that the answer can't have another sentence.
  await says(page, `${answer} Block ${count(blockNumber)}, `);
  const picture = await page.locator("main").getByRole("img").first().getAttribute("aria-label");
  equal(picture, answer, "what the picture says");
  for (const fact of [
    `Block ${count(blockNumber)}`,
    `Time ${momentText(blockTime)}`,
    `Sources Read from ${sources === 2 ? "two sources" : "one source"}`,
    `Chain check ${checkText(report)}`,
    `Report hash ${hash}`,
    `Snapshot hash ${snapshotHash}`,
  ]) {
    await says(section(page, "About this report"), fact);
  }
}

/** Answers what the browser asks the API at a path, instead of the API. It only ever happens inside of one page. */
export const intercept = (page: Page, path: string, answer: (route: Route) => Promise<void>) =>
  page.route((url) => url.pathname === path, answer);

/** From now on, the page of a token gets this as its newest report. It may be a copy with something else in it. */
export async function pretend(page: Page, report: Report): Promise<void> {
  const { hash, token } = report;
  await intercept(page, `/v1/tokens/${token.address}/reports`, (route) => route.fulfill({ json: { hash } }));
  await intercept(page, `/v1/reports/${hash}`, (route) => route.fulfill({ json: report }));
}

/** The first step of a report that has to wait for others. */
const WAITING = "Waiting for its turn";

/** W3, for real: a page of a token that nobody has asked about, up to its first reports. */
export async function firstReport(site: Site, play: Playground): Promise<string> {
  const { api } = site.stage;
  const token = await play.newToken();
  // The API remembers for 15 seconds that an address has no token, so it's no use to ask all the time.
  await until("The API's first look at a new token", async () => (await api.fetch(`/v1/tokens/${token}`)).ok, 60, 3);
  return site.visit({ name: "W3-first" }, async (page) => {
    const started = performance.now();
    await site.open(page, `/t/${token}`);
    const steps = page.getByRole("list", { name: "Making a report" });
    await steps.waitFor();
    const texts = await steps.getByRole("listitem").allInnerTexts();
    const [reading = "", ...others] = texts.filter((text) => text !== WAITING);
    ensure(/^Reading pools( at block [\d,]+)?$/.test(reading), `The first step is "${reading}"`);
    equal(others, ["Computing", "Checking with Uniswap"], "the other steps");
    const inEth = await shownReport(site, page);
    const seconds = ((performance.now() - started) / 1_000).toFixed(1);
    equal([inEth.token.address, inEth.quote.asset], [token, "ETH"], "what the report is about");
    await showsReport(page, inEth);

    // The other asset has a report of its own.
    await page.getByRole("group", { name: "Sold for" }).getByText("USDG", { exact: true }).click();
    await steps.waitFor();
    const inUsdg = await shownReport(site, page);
    equal([inUsdg.token.address, inUsdg.quote.asset], [token, "USDG"], "what the other report is about");
    await showsReport(page, inUsdg);
    return `the first report after ${seconds} seconds, with ${inEth.pools.length} pools for ETH and ${inUsdg.pools.length} for USDG`;
  });
}

/** W3 where tests only read: the report that a page has stays in view until there is a newer one. */
export async function nextReport(site: Site, { token }: Report): Promise<string> {
  return site.visit({ name: "W3-next" }, async (page) => {
    // The page asks for a newer report at once. Its question waits here for a while, as on a slow connection.
    let send = () => {};
    const isTime = new Promise<void>((done) => {
      send = done;
    });
    await intercept(page, `/v1/tokens/${token.address}/reports`, async (route) => {
      await isTime;
      await route.continue();
    });
    await site.open(page, `/t/${token.address}`);
    let old = await shownReport(site, page);
    const isOldInView = async () => {
      // Somebody else may ask for one too, and the page takes that over.
      if ((await shownHash(page)) !== old.hash) old = await shownReport(site, page);
      const words = `${answerText(old)} Updating. Showing block ${count(old.blockNumber)} from `;
      // The API still gives out a report that is younger than 30 seconds.
      return Date.now() / 1_000 - old.createdAt > 35 && (await textOf(page.locator("main"))).includes(words);
    };
    await until("A page that shows an old report while it waits for a newer one", isOldInView, 60);
    send();
    await until("A newer report", async () => (await shownHash(page)) !== old.hash, 90);
    const fresh = await shownReport(site, page);
    await showsReport(page, fresh);
    return `block ${old.blockNumber} stayed until block ${fresh.blockNumber} was there`;
  });
}

/** W3, simulated: a report that takes long. The API's answers about the job come from here, one after another. */
export async function slowReport(site: Site, report: Report): Promise<string> {
  const { address } = report.token;
  const { asset } = report.quote;
  let job: Job = { id: "slow", state: "queued", blockNumber: null, hash: null, error: null };
  const simulate = async (page: Page) => {
    job = { ...job, state: "queued", blockNumber: null, hash: null };
    await intercept(page, `/v1/tokens/${address}/reports`, (route) =>
      route.fulfill({ status: 202, json: { jobId: job.id } }),
    );
    await intercept(page, `/v1/jobs/${job.id}`, (route) => route.fulfill({ json: job }));
  };
  const stages = [
    ["queued", null, WAITING],
    ["reading", null, "Reading pools"],
    ["reading", "1234567", "Reading pools at block 1,234,567"],
    ["computing", "1234567", "Computing"],
    ["checking", "1234567", "Checking with Uniswap"],
  ] as const;

  await site.visit({ name: "W3-slow", signed: true }, async (page) => {
    await simulate(page);
    await intercept(page, `/v1/tokens/${address}`, async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), reports: { ETH: null, USDG: null } } });
    });
    await site.open(page, `/t/${address}`);
    for (const [state, blockNumber, text] of stages) {
      job = { ...job, state, blockNumber };
      await until(`"${text}" for people who listen to the page`, async () =>
        (await page.getByRole("status").allTextContents()).includes(text),
      );
      await page.getByRole("list", { name: "Making a report" }).getByText(text, { exact: true }).waitFor();
    }
    job = { ...job, state: "done", hash: report.hash };
    await showsReport(page, report);
  });

  // An older report stays in view for all that time.
  await site.visit({ name: "W3-updating", signed: true }, async (page) => {
    await simulate(page);
    const { reports } = await site.stage.api.get(`/v1/tokens/${address}`, tokenSchema);
    await site.open(page, `/t/${address}`);
    const old = reports[asset] ?? report;
    await until("The remark that an older report is shown", async () =>
      /Updating\. Showing block [\d,]+ from (less than a minute|\d+ (minute|hour|day)s?) ago\./.test(
        await textOf(page.locator("main")),
      ),
    );
    await says(page, answerText(old));
    job = { ...job, state: "done", hash: report.hash };
    await says(page, `Block ${count(report.blockNumber)}, `);
    ensure(!(await textOf(page.locator("main"))).includes("Updating."), "The page still says that it's updating");
  });
  return `${stages.length} steps in words, and an older report that stays until the new one is there`;
}

/** W3, simulated: every result of the chain check. A healthy system only ever has the first one. */
export async function chainChecks(site: Site, report: Report): Promise<string> {
  type Leg = Report["sizes"][number]["engine"]["legs"][number]["check"];
  const legs = report.sizes.flatMap(({ engine }) => engine.legs);
  ensure(legs.length > 1, `Report ${report.hash} has no pool that the engine computed`);
  /** A copy in which the quoter said something else about each part of a sale. */
  const copy = (chainCheck: Report["chainCheck"], of: (n: number) => Leg): Report => {
    let n = 0;
    const sizes = report.sizes.map((size) => {
      const changed = size.engine.legs.map((leg) => ({ ...leg, check: of(n++) }));
      return { ...size, engine: { ...size.engine, legs: changed } };
    });
    return { ...report, chainCheck, sizes };
  };
  const last = legs.length - 1;
  const copies: readonly { readonly shown: Report; readonly row: string }[] = [
    { shown: copy("match", () => "match"), row: "Match" },
    { shown: copy("partial", (n) => (n === last ? "unavailable" : "match")), row: "Not checked" },
    { shown: copy("differs", (n) => (n === last ? "differs" : "match")), row: "Differs" },
    { shown: copy("unavailable", () => "unavailable"), row: "Not checked" },
    { shown: onlyHooked(report), row: amountText(report.sizes.at(-1)?.best.out ?? "0", assetOf(report.quote.asset)) },
  ];
  await site.visit({ name: "W3-chain-check", signed: true }, async (page) => {
    for (const { shown, row } of copies) {
      await showCopy(site, page, shown);
      const table = section(page, "Pools").getByRole("table").first();
      const checks = await table.getByRole("row").getByRole("cell").last().innerText();
      equal(checks.trim(), row, `the end of the last pool's row, with "${shown.chainCheck}"`);
    }
  });
  return copies.map(({ shown }) => checkText(shown)).join(" / ");
}

/** Opens the page of a token with a copy of its report, and compares everything that the page says about it. */
async function showCopy(site: Site, page: Page, copy: Report): Promise<void> {
  await pretend(page, copy);
  await site.open(page, `/t/${copy.token.address}`);
  await showsReport(page, copy);
}

/** W3, simulated: the answers that the tokens of a test network hardly ever get. */
export async function otherAnswers(site: Site, report: Report): Promise<string> {
  const half = (amount: string) => String(BigInt(amount) / 2n);
  const dry: Report = {
    ...report,
    sizes: report.sizes.map((size) => ({ ...size, engine: { ...size.engine, sold: half(size.engine.sold) } })),
  };
  const hooked = onlyHooked(report);
  /** The pools run dry, and next to them there is one with a hook that would pay less. */
  const dryNextToHook: Report = {
    ...dry,
    hookedPools: hooked.hookedPools,
    sizes: dry.sizes.map((size) => ({ ...size, quotes: [{ pool: 0, out: half(size.best.out) }] })),
  };
  /** The quoter refuses the largest sales. */
  const refused = (many: number): Report => ({
    ...hooked,
    sizes: hooked.sizes.map((size, i) =>
      i < hooked.sizes.length - many ? size : { ...size, quotes: [], best: { source: "none", pool: null, out: "0" } },
    ),
  });
  const copies: readonly Report[] = [
    dry,
    dryNextToHook,
    { ...dry, skippedCount: 1, skippedPools: [{ id: report.hash, reason: "BEYOND_LIMIT" }] },
    refused(1),
    refused(hooked.sizes.length),
  ];
  await site.visit({ name: "W3-answers", signed: true }, async (page) => {
    for (const copy of copies) await showCopy(site, page, copy);
  });
  return copies.map(answerText).join(" / ");
}

/** A copy whose only pool has a hook, so all of its numbers come from Uniswap's quoter. */
const onlyHooked = (report: Report): Report => ({
  ...report,
  chainCheck: "quoted",
  reference: { kind: "hook", index: 0 },
  pools: [],
  hookedPools: [
    { index: 0, id: report.hash, spotPrice: "0.5", hook: report.token.address, feePips: 3_000, tickSpacing: 60 },
  ],
  sizes: report.sizes.map((size) => ({
    ...size,
    engine: { sold: "0", out: "0", legs: [] },
    quotes: [{ pool: 0, out: size.best.out }],
    best: { source: "hook", pool: 0, out: size.best.out },
    check: null,
  })),
});

const NO_TOKEN = "There's no token at this address.";
/** docs/08 section 11 and decision D-38. */
const PROBLEMS: readonly (readonly [code: ApiCode, text: string])[] = [
  ["TOKEN_NOT_FOUND", NO_TOKEN],
  ["NOT_ERC20", NO_TOKEN],
  ["BAD_DECIMALS", "This token reports an unusual number of decimals, so we can't read it."],
  ["BAD_SUPPLY", "This token reports an unusual supply, so we can't read it."],
  ["NO_POOLS", "We found no Uniswap v3 or v4 pool that buys this token for {quote}, so there's nothing to measure."],
  ["NO_POOLS", "The one pool that buys this token for {quote} has a hook that refused every sale we tried."],
  ["NOTHING_SELLABLE", "Every token is burned, locked or already in the pools."],
  ["TOO_MANY_TICKS", "This token's pools are too large to read in one go."],
  ["TOO_MANY_CALLS", "This token has too many pools or locks to read in one go."],
  ["ENGINES_DISAGREE", "Our two engines didn't agree, so we didn't publish a report. We've been notified."],
  ["SOURCES_DISAGREE", "Our two data sources didn't match. Try again in a moment."],
  ["REPORT_TIMEOUT", "The network is slow to answer. Try again in a moment."],
  ["UPSTREAM_UNAVAILABLE", "The network is slow to answer. Try again in a moment."],
];

/** W3: why there is no report, in words. One of them is real, and the others are simulated. */
export async function problems(site: Site, report: Report): Promise<string> {
  const nowhere: Address = "0x00000000000000000000000000000000c0ffee01";
  await site.visit({ name: "W3-no-token", allow: /status of 4\d\d|gave 4\d\d/ }, async (page) => {
    await site.open(page, `/t/${nowhere}`);
    await says(page.locator("main").getByRole("alert"), NO_TOKEN, 60);
    equal(await page.getByRole("button", { name: "Try again" }).count(), 0, "buttons to ask for no token again");
  });

  const { address } = report.token;
  const wrong: string[] = [];
  await site.visit({ name: "W3-problems", signed: true, allow: /status of (429|503)|gave (429|503)/ }, async (page) => {
    let answer: Parameters<Route["fulfill"]>[0] = {};
    let job: Job | null = null;
    await intercept(page, `/v1/tokens/${address}/reports`, (route) => route.fulfill(answer));
    await intercept(page, "/v1/jobs/problem", (route) => route.fulfill({ json: job }));
    const alert = page.locator("main").getByRole("alert");
    const shows = async (code: string, text: string) => {
      await site.open(page, `/t/${address}`);
      await alert.waitFor();
      const words = (await textOf(alert)).replace(/ Try again$/, "");
      if (words !== text) wrong.push(`${code} says "${words}" instead of "${text}"`);
      const again = await page.getByRole("button", { name: "Try again" }).count();
      if (text.includes("Try again") && again === 0) wrong.push(`${code} has no button to try again`);
    };
    for (const [code, words] of PROBLEMS) {
      const text = words.replace("{quote}", report.quote.asset);
      answer = { status: 202, json: { jobId: "problem" } };
      // Only the API knows why there are no pools. Everything else has the site's own words.
      const error = { code, message: code === "NO_POOLS" ? text : "Something else", v2Pair: null };
      job = { id: "problem", state: "failed", blockNumber: null, hash: null, error };
      await shows(code, text);
    }
    const refusal = (code: ApiCode) => ({ json: { error: { code, message: code, requestId: "simulated" } } });
    answer = { status: 503, ...refusal("REPORTS_BUSY") };
    await shows("REPORTS_BUSY", "Kireal has reached today's report limit. Earlier reports still work.");
    answer = {
      status: 429,
      headers: { "Retry-After": "17", "Access-Control-Expose-Headers": "Retry-After" },
      ...refusal("RATE_LIMITED"),
    };
    await shows("RATE_LIMITED", "Too many requests. Try again in 17 seconds.");

    // The button asks once more, and this time there is a report.
    answer = { json: { hash: report.hash } };
    await page.getByRole("button", { name: "Try again" }).click();
    await alert.waitFor({ state: "detached" });
    await showsReport(page, report);
  });
  ensure(wrong.length === 0, wrong.join(" | "));
  return `${PROBLEMS.length + 2} reasons`;
}
