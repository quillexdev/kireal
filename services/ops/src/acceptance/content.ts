import { lockSchema, pageOf, reportItem, reportSchema } from "@kireal/api/schemas";
import { API_CODES, type ApiCode } from "@kireal/engine";
import environments from "../../../../deployments/environments.json" with { type: "json" };
import { describeApiError } from "../../../api/src/errors.ts";
import { checkExternalLinks, deadInternalLinks } from "./content/links.ts";
import { readPage, readScripts } from "./content/pages.ts";
import { NOT_SHOWN, REVIEWED } from "./content/reviewed.ts";
import { accountIn, hasSdk, keyedUrlsIn, literalsOf } from "./content/scripts.ts";
import { forbiddenIn, fromTestNetworksIn, notEnglishIn, unreviewedIn, withoutNames } from "./content/words.ts";
import { ensure, equal, type Suite } from "./suite.ts";
import { placesOf } from "./web/pages.ts";
import { nothingIn, Site } from "./web/site.ts";
import type { Stage } from "./web/stage.ts";

/** Pages about one thing, and pages that nobody should find with a search engine. */
const NOT_IN_SITEMAP = ["token", "report", "lock", "launch", "not-found"];

/** docs/12 section 7: everything that somebody could read, on the pages, in the scripts and from the API. */
export async function contentSuite(t: Suite, stage: Stage): Promise<void> {
  const { api, web, signal, env } = stage;
  const [report] = (await api.get("/v1/reports?limit=1", pageOf(reportItem))).items;
  ensure(report !== undefined, "There is no report yet whose page could be read");
  const places = [...(await placesOf(stage, await api.get(`/v1/reports/${report.hash}`, reportSchema)))];
  const sitemap = await readSitemap(stage);
  for (const path of sitemap.paths) {
    if (!places.some((place) => place.path === path)) places.push({ name: path.slice(1).replaceAll("/", "-"), path });
  }

  const site = await Site.open(stage);
  const unreadable: string[] = [];
  const read = await Promise.all(
    places.map((place) =>
      readPage(site, place).catch((error: Error) => void unreadable.push(`${place.path}: ${error.message}`)),
    ),
  ).finally(() => site.close());
  const pages = read.filter((page) => page !== undefined);
  const names = await namesOfTokens(stage);
  const scripts = await readScripts(pages, signal);
  const literals = [...scripts].map(([url, source]) => ({
    file: url.split("/").at(-1),
    texts: literalsOf(source).filter((text) => !NOT_SHOWN.some((known) => known.text.test(text))),
  }));

  /** Where each wrong sentence stands. The same one on many pages is named once. */
  const onPages = (wrongIn: (texts: readonly string[]) => readonly string[]) => {
    const found = new Map<string, string>();
    for (const { path, texts } of pages) {
      for (const sentence of wrongIn(texts.map((text) => withoutNames(text, names)))) {
        if (!found.has(sentence)) found.set(sentence, path);
      }
    }
    return [...found].map(([sentence, path]) => `"${sentence}" on ${path}`);
  };
  const inScripts = (wrongIn: (texts: readonly string[]) => readonly string[]) =>
    literals.flatMap(({ file, texts }) => wrongIn(texts).map((sentence) => `"${sentence.slice(0, 200)}" in ${file}`));
  const messages = await messagesOf(stage);
  const count = pages.reduce((sum, { texts }) => sum + texts.length, 0);

  await Promise.all([
    t.test("C1", "every page can be read, and says that it's in English", async () => {
      nothingIn(stage, unreadable, "a page can't be read");
      for (const { path, lang } of pages) equal(lang, "en", `the language of ${path}`);
      return `${pages.length} pages with ${count} texts`;
    }),
    t.test("C2", "no page has a word that Kireal doesn't use", async () => {
      nothingIn(stage, onPages(forbiddenIn), "a forbidden word");
      return `${count} texts`;
    }),
    t.test("C3", "somebody has read every sentence with demo, sample, safe, secure or 100%", async () => {
      nothingIn(
        stage,
        onPages((texts) => unreviewedIn(texts, REVIEWED)),
        "a sentence that needs a look",
      );
      return `${REVIEWED.length} kinds of sentences were read before`;
    }),
    t.test("C4", "every text is in English", async () => {
      nothingIn(stage, onPages(notEnglishIn), "a text that isn't English");
      return `${count} texts`;
    }),
    t.test("C5", "the texts in the scripts keep the same rules", async () => {
      const rules = [forbiddenIn, notEnglishIn, (texts: readonly string[]) => unreviewedIn(texts, REVIEWED)];
      nothingIn(stage, rules.flatMap(inScripts), "a wrong text in a script");
      return `${literals.reduce((sum, { texts }) => sum + texts.length, 0)} texts in ${scripts.size} scripts`;
    }),
    t.test("C6", "no script has a key, a node with a key, or Uniswap's SDK", async () => {
      const own = [web, stage.apiUrl].map((url) => new URL(url).host);
      const accounts = new Set(JSON.stringify(environments).match(/0x[0-9a-f]{40}/g));
      const problems = [...scripts, ...pages.map(({ path, html }) => [path, html] as const)].flatMap(
        ([place, source]) => {
          const account = accountIn(source, accounts);
          return [
            ...(stage.secrets.some((secret) => source.includes(secret))
              ? [`${place} has a secret of this service`]
              : []),
            ...(account ? [`${place} has the key of ${account}`] : []),
            ...(hasSdk(source) ? [`${place} has Uniswap's v3 SDK`] : []),
            // The rest of such a URL is a secret, so nobody should print it.
            ...keyedUrlsIn(source, own).map((url) => `${place} has a key for ${new URL(url).host}`),
          ];
        },
      );
      nothingIn(stage, problems, "something that nobody should see");
      return `${scripts.size} scripts and ${pages.length} pages, compared with ${stage.secrets.length} secrets`;
    }),
    t.test("C7", "the API's messages keep the same rules", async () => {
      const wrong = [...forbiddenIn(messages), ...notEnglishIn(messages), ...unreviewedIn(messages, REVIEWED)];
      nothingIn(stage, wrong, "a wrong message");
      return `${messages.length} messages`;
    }),
    t.test("C8", "every link inside of the site leads somewhere", async () => {
      nothingIn(stage, await deadInternalLinks(web, pages, signal), "a dead link");
      return `${new Set(pages.flatMap(({ links }) => links)).size} links`;
    }),
    t.test("C9", "every page elsewhere that the site links to is there", async () => {
      const urls = pages
        .flatMap(({ links }) => links)
        .filter((url) => /^https?:/.test(url) && new URL(url).origin !== web);
      const { alive, dead, refused, hosts } = await checkExternalLinks(urls, signal);
      nothingIn(stage, dead, "a dead link to another site");
      return `${alive} links on ${hosts.join(", ")}${refused.length > 0 ? `. Not answered: ${refused.join(", ")}` : ""}`;
    }),
    t.test("C10", "the sitemap has every public page", async () => {
      ensure(sitemap.problem === null, sitemap.problem ?? "");
      const missing = places.filter(
        ({ name, path }) => !NOT_IN_SITEMAP.includes(name) && !sitemap.paths.includes(path),
      );
      ensure(missing.length === 0, `The sitemap doesn't have ${missing.map(({ path }) => path).join(", ")}`);
      return `${sitemap.paths.length} pages`;
    }),
    ...(env === "production"
      ? [
          t.test("C11", "nothing comes from the networks for tests", async () => {
            const everywhere = [
              ...pages.flatMap(({ path, html, texts }) =>
                [html, ...texts].map((text) => [path, withoutNames(text, names)] as const),
              ),
              ...literals.flatMap(({ file, texts }) => texts.map((text) => [file, text] as const)),
              ...messages.map((text) => ["the API", text] as const),
            ];
            const problems = everywhere.flatMap(([place, text]) =>
              fromTestNetworksIn(text, environments).map((found) => `${place} has ${found}`),
            );
            nothingIn(stage, [...new Set(problems)], "something from a network for tests");
            return `${everywhere.length} texts`;
          }),
        ]
      : []),
  ]);
}

/** The pages in sitemap.xml, as paths of this site. */
async function readSitemap({ web, signal }: Stage): Promise<{ paths: readonly string[]; problem: string | null }> {
  const answer = await fetch(`${web}/sitemap.xml`, { signal });
  const text = await answer.text();
  if (!answer.ok) return { paths: [], problem: `sitemap.xml answers ${answer.status}` };
  const urls = [...text.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url = ""]) => new URL(url));
  const strange = urls.find(({ origin }) => origin !== web);
  return {
    paths: urls.filter(({ origin }) => origin === web).map(({ pathname }) => pathname),
    problem: strange ? `The sitemap names ${strange.href}, which isn't on this site` : null,
  };
}

/** Symbols and names that people gave their tokens. They may be in any language, and say anything. */
async function namesOfTokens({ api }: Stage): Promise<readonly string[]> {
  const [reports, locks] = await Promise.all([
    api.get("/v1/reports?limit=100", pageOf(reportItem)),
    api.get("/v1/locks?limit=100", pageOf(lockSchema)),
  ]);
  const tokens = [...reports.items, ...locks.items].map(({ token }) => token);
  return [...new Set(tokens.flatMap(({ symbol, name }) => [symbol ?? "", name ?? ""]))].filter((name) => name !== "");
}

/** Everything that the API can say in words: its errors, and the description of itself. */
async function messagesOf({ api }: Stage): Promise<readonly string[]> {
  const say = (code: ApiCode, more = {}) =>
    describeApiError(code, "reference", { quote: "ETH", seconds: 5, ...more }).body.error.message;
  const noPools = [{ indexPercent: 40 }, { refused: 1 }, { refused: 2 }].map((more) => say("NO_POOLS", more));
  const errors = [...API_CODES.map((code) => say(code)), ...noPools];
  const answer = await api.fetch("/v1/tokens/0x00000000000000000000000000000000c0ffee01");
  const { error } = (await answer.json()) as { error: { message: string } };
  ensure(errors.includes(error.message), `The API says "${error.message}", which isn't one of this version's messages`);
  const words: string[] = [];
  const walk = (value: unknown, key: string): void => {
    if (typeof value === "string" && /^(?:title|summary|description)$/.test(key)) words.push(value);
    else if (typeof value === "object" && value !== null)
      for (const [name, inner] of Object.entries(value)) walk(inner, name);
  };
  walk(await (await api.fetch("/v1/openapi.json")).json(), "");
  return [...new Set([...errors, ...words])];
}
