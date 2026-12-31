import { readdir, rm } from "node:fs/promises";
import { pageOf, type Report, reportItem, reportSchema } from "@kireal/api/schemas";
import type { Suite } from "../suite.ts";
import { anchors, anchorTrouble } from "./anchor.ts";
import { opensByItself, readConfig } from "./closed.ts";
import { createsFromLab, createsLocks, createTrouble } from "./creating.ts";
import { homePage, search } from "./home.ts";
import { locksByKeyboard, reportByKeyboard } from "./keyboard.ts";
import { curveLab, mathLab, vestingLab } from "./labs.ts";
import { lockPhases, movesLock, releasesForOthers, releaseTrouble } from "./lock.ts";
import { lookAt } from "./look.ts";
import { staysStill } from "./motion.ts";
import { filledPlaces, placesOf } from "./pages.ts";
import { recomputes, sharedLink, sizesAndAmounts } from "./report.ts";
import { nothingIn, Site, WIDTHS } from "./site.ts";
import { answersQuickly, firstScripts, lighthouses, recomputesQuickly } from "./speed.ts";
import type { Stage } from "./stage.ts";
import { chosenTheme } from "./theme.ts";
import { chainChecks, firstReport, nextReport, otherAnswers, problems, slowReport } from "./token.ts";
import { newestInHistory, reportHistory, tokenWithPast, unlocksAhead } from "./token-now.ts";

/** One page of each layout. Lighthouse needs about 20 seconds for each. */
const LAYOUTS = ["home", "token", "report", "locks", "lab-curve", "verify", "docs", "status"];
/** The most different ones are enough to see how a page changes its look. */
const THEMED = ["home", "report", "lock", "docs"];

/** Does something when it's first needed, and gives everybody the same result. */
function once<T>(run: () => Promise<T>): () => Promise<T> {
  let result: Promise<T> | undefined;
  return () => (result ??= run());
}

/**
 * docs/12 section 6, in a real browser. Production only gets the cases that say something about this deployment (section
 * 1): nothing that needs a wallet, and nothing that takes long and is the same everywhere.
 */
export async function webSuite(t: Suite, stage: Stage): Promise<void> {
  // Pictures of an earlier run could be taken for new ones.
  await rm(stage.pictures, { recursive: true, force: true });
  const site = await Site.open(stage);
  try {
    const { play } = stage;
    const isProduction = stage.env === "production";
    const report = play ? await stage.api.report(await play.newToken(), "ETH") : await newestReport(stage);
    const others = await differentReports(stage, report);
    const places = await placesOf(stage, report);
    const themed = places.filter(({ name }) => THEMED.includes(name));
    const { locksOpen } = await readConfig(site);
    const past = play && once(() => tokenWithPast(stage, play));
    // These tests look at the same pages, so they're opened only once for all of them.
    const look = once(() =>
      Promise.all([
        ...[...places, ...filledPlaces(report)].map((place) => lookAt(site, place)),
        ...(past ? [past().then(({ address }) => lookAt(site, { name: "token-past", path: `/t/${address}` }))] : []),
      ]),
    );

    await Promise.all([
      t.test("W1", "the first page needs no wallet, and shows the newest reports", () => homePage(site)),
      t.test("W2", "a token is found by its address and by its symbol", () => search(site, report.token)),
      play
        ? t.test("W3", "a new token gets a report for ETH and one for USDG", () => firstReport(site, play))
        : t.test("W3", "an old report stays until there is a newer one", () => nextReport(site, report)),
      t.test("W3-steps", "a slow report says what it's doing (simulated)", () => slowReport(site, report)),
      t.test("W3-checks", "every result of the chain check (simulated)", () => chainChecks(site, report)),
      t.test("W3-answers", "every other kind of answer (simulated)", () => otherAnswers(site, report)),
      t.test("W3-problems", "why there is no report, in words (simulated but one)", () => problems(site, report)),
      t.test("W4", "the slider and own amounts give what the engine gives", async () => {
        const seen = await Promise.all([report, ...others].map((one) => sizesAndAmounts(site, one)));
        return seen.join(". ");
      }),
      t.test("W5", "a report computed again matches, and a changed one doesn't", () => recomputes(site, report)),
      t.test("W6", "a copied link shows the same report, and so does its picture for messages", () =>
        sharedLink(site, report, others),
      ),
      ...(play && past
        ? [
            t.test("W3-history", "every report about a token is in its history", async () =>
              reportHistory(site, await past()),
            ),
            t.test("W3-newest", "a report that is made while somebody looks is in the history, too", async () =>
              newestInHistory(site, await past()),
            ),
            t.test("W3-unlocks", "what unlocks in 90 days, and what today's pools would pay for it", async () =>
              unlocksAhead(site, await past()),
            ),
            t.test("W7", "lines that are typed, pasted and loaded from a file become exactly these locks", () =>
              createsLocks(site, play),
            ),
            t.test("W7-lab", "a plan from the Vesting lab becomes locks", () => createsFromLab(site, play)),
            t.test("W8", "the page of a lock says what the contract says, in every phase", () =>
              lockPhases(site, play),
            ),
            t.test("W8-release", "anybody can release a lock, and its beneficiary gets the tokens", () =>
              releasesForOthers(site, play),
            ),
            t.test("W8-move", "a lock is offered, taken back, offered again and accepted", () => movesLock(site, play)),
            t.test("W9", "a report is anchored from its page, on a slow connection", () =>
              anchors(site, play, { name: "W9", path: `/r/${report.hash}` }),
            ),
            t.test("W9-token", "a report is anchored from the page of its token, on a slow connection", async () => {
              const { token } = await stage.api.report(await play.newToken(), "ETH");
              return anchors(site, play, { name: "W9-token", path: `/t/${token.address}` });
            }),
            t.test("W10", "the Curve lab counts like the engine, and a link brings everything back", () =>
              curveLab(site),
            ),
            t.test("W10-vesting", "the Vesting lab counts like the engine, and a link brings everything back", () =>
              vestingLab(site),
            ),
            t.test("W10-math", "the Math explorer shows that the browser and the contract get the same", () =>
              mathLab(site),
            ),
            t.test("W11", "trouble in the wallet while anchoring", () => anchorTrouble(site, play, report)),
            t.test("W11-create", "trouble in the wallet while creating a lock", () => createTrouble(site, play)),
            t.test("W11-release", "trouble in the wallet while releasing a lock", () => releaseTrouble(site, play)),
            t.test("W14-locks", "a lock is created and released with the keyboard alone", () =>
              locksByKeyboard(site, play),
            ),
          ]
        : []),
      t.test("W12", "every page passes axe in both themes", async () => {
        const all = await look();
        const found = all.flatMap(({ access }) => access);
        nothingIn(stage, found, "a page is hard to use for somebody, or can't be opened");
        return `${all.length} pages at ${WIDTHS.length} widths`;
      }),
      t.test("W12-theme", "a chosen theme reaches every text, and stays", () => chosenTheme(site, themed)),
      t.test("W12-motion", "nothing moves for people who asked for less motion", () => staysStill(site, themed)),
      t.test("W12-touch", "on a phone, everything to touch is at least 44 px high", async () => {
        const all = await look();
        const found = all.flatMap(({ touch }) => touch);
        nothingIn(stage, found, "something is hard to touch, or a page can't be opened");
        return `${all.length} pages`;
      }),
      t.test("W13", "no page scrolls sideways, and nothing is cut off or broken, from 360 to 1920 px", async () => {
        const all = await look();
        const found = all.flatMap(({ layout }) => layout);
        nothingIn(stage, found, "a page doesn't fit, or can't be opened");
        const pictures = (await readdir(stage.pictures)).filter((name) => /-\d+-(?:light|dark)\.png$/.test(name));
        return `${pictures.length} pictures of ${all.length} pages are in ${stage.pictures}`;
      }),
      t.test(
        "W15",
        locksOpen
          ? "closed locks are explained, and open without a reload (simulated, because they're already open here)"
          : "closed locks are explained, and open without a reload (the opening is simulated)",
        () => opensByItself(site, report),
      ),
      ...(isProduction
        ? []
        : [
            t.test("W14", "the page of a report works with the keyboard alone", () => reportByKeyboard(site, report)),
            t.test("W16-scripts", "the first JavaScript of every page has at most 160 KB", () =>
              firstScripts(site, places),
            ),
          ]),
    ]);
    if (isProduction) return;
    // These measure time, so nothing else may run.
    await t.test("W16-recompute", "a slow phone computes a report again within three seconds", () =>
      recomputesQuickly(site, report),
    );
    await t.test("W16-keys", "the page of a report answers keys at once on a slow phone", () =>
      answersQuickly(site, report),
    );
    await t.test("W16", "Lighthouse for phones, the median of three runs", () =>
      lighthouses(
        site,
        places.filter(({ name }) => LAYOUTS.includes(name)),
      ),
    );
  } finally {
    await site.close();
  }
}

/** The newest report that has everything the tests need. It's for ETH, because the page of a token starts with that. */
async function newestReport({ api }: Stage): Promise<Report> {
  const { items } = await api.get("/v1/reports?limit=50", pageOf(reportItem));
  for (const { hash, chainCheck, quote, token } of items) {
    if (chainCheck !== "match" || quote !== "ETH" || !token.symbol) continue;
    const report = await api.get(`/v1/reports/${hash}`, reportSchema);
    if (report.sizes.flatMap(({ engine }) => engine.legs).length > 1) return report;
  }
  throw new Error("There is no report yet that could be tested");
}

/** Up to three more reports, about other tokens. One of them is for USDG, if there is one. */
async function differentReports({ api }: Stage, { token }: Report): Promise<readonly Report[]> {
  const { items } = await api.get("/v1/reports?limit=50", pageOf(reportItem));
  const first = [...items.filter(({ quote }) => quote === "USDG"), ...items];
  const hashes = new Map(
    first.filter((item) => item.token.address !== token.address).map((item) => [item.token.address, item.hash]),
  );
  return Promise.all([...hashes.values()].slice(0, 3).map((hash) => api.get(`/v1/reports/${hash}`, reportSchema)));
}
