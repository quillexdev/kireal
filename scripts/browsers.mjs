// Opens the website in the browsers of docs/08 section 13 that the suite "web" doesn't have: Firefox, and the engine of
// Safari on a computer, a phone and a tablet. It visits every page and does there what people do. It only reads.
//   node scripts/wb.mjs --lines 200 --timeout 900 "node scripts/browsers.mjs <environment> [device,...] [pages|flows]"
// It can also be a command of scripts/system.mjs, which says with WEB_URL and API_URL where its website is. That only
// works in Firefox, because Safari's engine wants https there, and that website doesn't have it. Pictures go to
// browsers/<environment> in DATA_DIR, or in /work on the workbench.
import { mkdirSync } from "node:fs";
import { devices, firefox, webkit } from "@playwright/test";
import { placeOf } from "./variables.mjs";

const DESKTOP = { viewport: { width: 1280, height: 900 } };
const DEVICES = {
  firefox: [firefox, DESKTOP],
  safari: [webkit, DESKTOP],
  iphone: [webkit, devices["iPhone 15"]],
  ipad: [webkit, devices["iPad Mini"]],
};
const [environment = "rehearsal", chosen = Object.keys(DEVICES).join(), part = "all"] = process.argv.slice(2);
const place = placeOf(environment);
const { API_URL: api = place.api, WEB_URL: site = place.web, DATA_DIR = "/work" } = process.env;
const pictures = `${DATA_DIR}/browsers/${environment}`;
mkdirSync(pictures, { recursive: true });

const ask = async (path) => {
  const response = await fetch(`${api}${path}`);
  if (!response.ok) throw new Error(`${path} answers ${response.status}`);
  return response.json();
};
const [config, reports, locks, sitemap] = await Promise.all([
  ask("/v1/config"),
  ask("/v1/reports?limit=20"),
  ask("/v1/locks?limit=1"),
  fetch(`${site}/sitemap.xml`).then((response) => response.text()),
]);
const [report] = reports.items;
const [lock] = locks.items;
if (!report) throw new Error("There is no report yet, so there's nothing to look at.");
const symbol = reports.items.find((one) => /^[A-Za-z0-9]{2,12}$/.test(one.token.symbol ?? ""))?.token.symbol;
const known = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => new URL(url));
if (known.length === 0) throw new Error(`${site}/sitemap.xml names no page.`);
// The website knows its own address. The owner's domain is only in owner.env, which the workbench doesn't have.
const [{ origin: web }] = known;
const paths = [
  ...known.map(({ pathname }) => pathname),
  // Production hides this page and answers 404.
  ...(environment === "production" ? [] : ["/launch"]),
  `/r/${report.hash}`,
  `/t/${report.token.address}`,
  ...(lock ? [`/locks/${lock.id}`] : []),
];
const nameOf = (path) =>
  path
    .replace(/^\//, "")
    .replace(/0x([0-9a-f]{6})[0-9a-f]+/, "$1")
    .replaceAll("/", "-") || "home";

let failures = 0;
async function look(device) {
  const [engine, options] = DEVICES[device];
  const browser = await engine.launch();
  const context = await browser.newContext(options);
  console.log(`== ${device}: ${engine.name()} ${browser.version()}`);
  const tell = (what, detail, troubles) => {
    if (troubles.length > 0) failures++;
    console.log(`${troubles.length > 0 ? "FAIL" : "ok  "} ${what}  ${detail ?? ""} ${troubles.join(" | ")}`);
  };

  /** Playwright adds styles of its own for a picture, and the website's rules refuse them. That's no trouble. */
  let quiet = false;
  const picture = async (page, name) => {
    quiet = true;
    // A page can be longer than a picture may be.
    const fullPage = await page.evaluate(() => document.documentElement.scrollHeight < 30_000);
    await page.screenshot({ path: `${pictures}/${name}-${device}.png`, fullPage, scale: "css" });
    await page.waitForTimeout(150);
    quiet = false;
  };
  const visit = async (what, path, run) => {
    const page = await context.newPage();
    const troubles = [];
    page.on("console", (message) => {
      // Safari's engine says about every page that it isn't isolated from other sites. Nothing here needs that.
      const isTrouble =
        ["error", "warning"].includes(message.type()) && !message.text().includes("cross-origin isolated");
      if (isTrouble && !quiet) troubles.push(`${message.type()}: ${message.text().slice(0, 300)}`);
    });
    page.on("pageerror", (error) => troubles.push(`error: ${error.message.slice(0, 300)}`));
    let detail;
    try {
      const answer = await page.goto(web + path, { waitUntil: "load", timeout: 45_000 });
      // Firefox says 304 about a page that it has seen before, if the server only confirms that it's still the same.
      if (![200, 304].includes(answer?.status())) throw new Error(`The page answers ${answer?.status()}.`);
      detail = await run(page);
    } catch (error) {
      troubles.push(error.message.split("\n")[0].slice(0, 300));
      await picture(page, `trouble-${what.replaceAll(/\W+/g, "-")}`).catch(() => {});
    }
    await page.close();
    tell(what, detail, troubles);
  };

  if (part !== "flows") {
    for (const path of paths) {
      await visit(path, path, async (page) => {
        // An inline script hides the page until its font is there.
        await page.waitForFunction(() => getComputedStyle(document.body).visibility === "visible", null, {
          timeout: 8_000,
        });
        await page.waitForLoadState("networkidle", { timeout: 12_000 }).catch(() => {});
        await page.waitForTimeout(500);
        const { font, tooWide, title, height } = await page.evaluate(() => {
          const { scrollWidth, clientWidth, scrollHeight } = document.documentElement;
          const title = document.querySelector("h1")?.textContent ?? "";
          return {
            font: document.fonts.check("1em 'Instrument Sans'"),
            tooWide: scrollWidth - clientWidth,
            title,
            height: scrollHeight,
          };
        });
        if (!font) throw new Error("The font isn't there.");
        if (tooWide > 0) throw new Error(`The page is ${tooWide} px wider than the screen.`);
        if (!title) throw new Error("There is no heading.");
        await picture(page, nameOf(path));
        return `${height} px  ${title.replaceAll(/\s+/g, " ").slice(0, 80)}`;
      });
    }
  }
  if (part !== "pages") {
    await visit("a report: recompute, slider, amount, copy, download", `/r/${report.hash}`, async (page) => {
      await page.getByRole("button", { name: "Recompute", exact: true }).click();
      await page.getByText("Your browser computed the same report, byte for byte.").waitFor({ timeout: 40_000 });
      const slider = page.getByRole("slider", { name: "Sale size" }).first();
      const spoken = () => slider.getAttribute("aria-valuetext");
      const before = await spoken();
      await slider.focus();
      await page.keyboard.press("ArrowLeft");
      if ((await until(spoken, (after) => after !== before)) === before) throw new Error("The slider doesn't move.");
      const amount = page.getByRole("textbox", { name: "Your amount" });
      if (await amount.count()) {
        await amount.fill("1");
        await page.getByText(/^Selling 1 /).waitFor({ timeout: 20_000 });
      }
      await page.getByRole("button", { name: "Copy link" }).click();
      await page.getByText("Copied", { exact: true }).first().waitFor({ timeout: 5_000 });
      const [download] = await Promise.all([
        page.waitForEvent("download", { timeout: 20_000 }),
        page.getByText("Download snapshot").click(),
      ]);
      await picture(page, "flow-report");
      return download.suggestedFilename();
    });
    if (symbol) {
      await visit("the search", "/", async (page) => {
        const field = page.getByRole("combobox").first();
        await field.click();
        await field.pressSequentially(symbol, { delay: 40 });
        const first = page.getByRole("option").first();
        await first.waitFor({ timeout: 15_000 });
        await picture(page, "flow-search");
        await first.click();
        await page.waitForURL(/\/t\/0x[0-9a-f]{40}/, { timeout: 15_000 });
      });
    }
    await visit("the theme", "/docs", async (page) => {
      const color = () => page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
      const choose = (name) => page.getByRole("radio", { name }).or(page.getByRole("button", { name })).first();
      const light = await color();
      await choose("Dark").click({ force: true });
      const dark = await until(color, (now) => now !== light);
      await page.reload();
      if (dark === light || (await color()) !== dark) throw new Error("The dark theme doesn't stay.");
      await choose("System").click({ force: true });
      await until(color, (now) => now === light);
      return `${light} and ${dark}`;
    });
    await visit("the curve lab", "/lab/curve", async (page) => {
      await page.getByLabel("Virtual ETH").fill("1.5");
      await page.getByLabel("Virtual tokens").fill("1000000000");
      await page.getByLabel("Tokens for sale").fill("800000000");
      await page.getByText(/^Selling all/).waitFor({ timeout: 15_000 });
      await page.waitForURL(/#.*eth=1\.5/, { timeout: 5_000 });
      await picture(page, "flow-curve");
    });
    await visit("the vesting lab", "/lab/vesting", async (page) => {
      const fields = { name: "Team", amount: "250000", start: "2027-01-31", cliff: "2027-07-31", end: "2029-01-31" };
      for (const [field, value] of Object.entries(fields)) await page.getByLabel(`Line 1, ${field}`).fill(value);
      await page.getByText("All 250,000 tokens would be unlocked by").waitFor({ timeout: 15_000 });
      await picture(page, "flow-vesting");
    });
    await visit("the math explorer", "/lab/math#mulDiv.a=1000&mulDiv.b=997&mulDiv.d=1000", async (page) => {
      const part = page.locator("#function-mulDiv");
      await part.getByText("997", { exact: true }).last().waitFor({ timeout: 15_000 });
      if (!config.contractsReady) return "only in the browser, because the contracts aren't there yet";
      await part.getByText("Same", { exact: true }).waitFor({ timeout: 20_000 });
      return "the contract gets the same";
    });
    await visit("Verify", "/verify", async (page) => {
      await page.getByLabel("Report link or hash").fill(report.hash);
      await page.getByRole("button", { name: "Check the report" }).click();
      await page.getByText("Match", { exact: true }).first().waitFor({ timeout: 40_000 });
      await picture(page, "flow-verify");
    });
    if (lock) {
      await visit("the wallets", `/locks/${lock.id}`, async (page) => {
        await page.getByRole("button", { name: "Connect wallet" }).first().click();
        await page.getByText("No wallet found.").waitFor({ timeout: 15_000 });
        await picture(page, "flow-wallets");
        await page.keyboard.press("Escape");
        await page.getByText("No wallet found.").waitFor({ state: "hidden", timeout: 5_000 });
      });
    }
  }
  await browser.close();
}

/** Asks until the answer is right, at most three seconds. Gives back the last answer. */
async function until(question, isRight) {
  const end = Date.now() + 3_000;
  let answer = await question();
  while (!isRight(answer) && Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    answer = await question();
  }
  return answer;
}

for (const device of chosen.split(",")) await look(device);
console.log(failures === 0 ? "Everything works." : `${failures} failed.`);
process.exitCode = failures === 0 ? 0 : 1;
