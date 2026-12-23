/// <reference lib="dom" />
import { ensure } from "../suite.ts";
import type { Place } from "../web/pages.ts";
import { type Site, settle } from "../web/site.ts";

/** Everything that a page says and where it leads. */
export interface PageContent {
  readonly path: string;
  readonly lang: string;
  /** What people read, hear or find in a tooltip, one paragraph or label at a time. Names of tokens are left out. */
  readonly texts: readonly string[];
  /** Where links lead, as whole URLs. */
  readonly links: readonly string[];
  /** Icons, pictures and the manifest. */
  readonly files: readonly string[];
  readonly scripts: readonly string[];
  /** What a link to a part of this page can point to. */
  readonly ids: ReadonlySet<string>;
  /** The page as the server sent it. */
  readonly html: string;
}

/** Runs in the page. */
function read() {
  const SPOKEN = [
    "aria-label",
    "aria-valuetext",
    "aria-description",
    "aria-roledescription",
    "title",
    "alt",
    "placeholder",
  ];
  const texts = new Set<string>([document.title]);
  let line = "";
  const end = () => {
    texts.add(line.replace(/\s+/g, " ").trim());
    line = "";
  };
  const walk = (node: Node): void => {
    if (node instanceof Text) line += node.data;
    if (!(node instanceof Element) || node.matches("script, style, template")) return;
    for (const name of SPOKEN) texts.add(node.getAttribute(name) ?? "");
    // Somebody else gave this name to their token.
    if (node.matches("bdi")) {
      line += "…";
      return;
    }
    const { display } = getComputedStyle(node);
    const isInLine = display === "contents" || display.startsWith("inline");
    if (!isInLine) end();
    for (const child of node.childNodes) walk(child);
    if (!isInLine) end();
  };
  walk(document.body);
  end();
  for (const meta of document.querySelectorAll("meta[content]")) {
    const name = meta.getAttribute("name") ?? meta.getAttribute("property") ?? "";
    if (/description|title|site_name|alt$/.test(name)) texts.add(meta.getAttribute("content") ?? "");
  }
  texts.delete("");
  const urls = (selector: string, attribute: string) =>
    [...document.querySelectorAll(selector)].map(
      (element) => new URL(element.getAttribute(attribute) ?? "", document.baseURI).href,
    );
  return {
    lang: document.documentElement.lang,
    texts: [...texts],
    links: urls("a[href]", "href"),
    files: [
      ...urls('link[rel~="icon"], link[rel="apple-touch-icon"], link[rel="manifest"]', "href"),
      ...urls("img[src]", "src"),
      ...urls('meta[property="og:image"]', "content"),
    ],
    scripts: urls("script[src]", "src"),
    ids: [...document.querySelectorAll("[id]")].map(({ id }) => id),
  };
}

/** Opens a page, waits until it has everything, and reads it. */
export const readPage = (site: Site, { name, path, status }: Place): Promise<PageContent> =>
  site.visit({ name: `read-${name}`, signed: true, ...(status === 404 && { allow: /404/ }) }, async (page) => {
    const html = await (await site.open(page, path, status)).text();
    await settle(page);
    const { ids, ...content } = await page.evaluate(read);
    ensure(content.texts.length > 5, `${path} has almost no text`);
    return { path, html, ...content, ids: new Set(ids) };
  });

/** Every script that the site has, by its URL. Those that load later are only named in other scripts. */
export async function readScripts(
  pages: readonly PageContent[],
  signal: AbortSignal,
): Promise<ReadonlyMap<string, string>> {
  const scripts = new Map<string, string>();
  const open = [...new Set(pages.flatMap((page) => page.scripts))];
  const asked = new Set(open);
  while (open.length > 0) {
    await Promise.all(
      open.splice(0, 8).map(async (url) => {
        const answer = await fetch(url, { signal });
        ensure(answer.ok, `${url} answered ${answer.status}`);
        const source = await answer.text();
        scripts.set(url, source);
        for (const [path] of source.matchAll(/static\/chunks\/[\w~./-]+\.js/g)) {
          const next = new URL(`/_next/${path}`, url).href;
          if (!asked.has(next)) open.push(next);
          asked.add(next);
        }
      }),
    );
  }
  return scripts;
}
