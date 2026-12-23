import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { headingId } from "../../components/docs/heading-id";
import { DOCS, docPath } from ".";

const REPO = new URL("../../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, REPO), "utf8");
/** Every file in a folder of the website, and in the folders inside it. */
const filesIn = (folder: string) =>
  readdirSync(new URL(`apps/web/${folder}`, REPO), { recursive: true, encoding: "utf8" }).map(
    (path) => `apps/web/${folder}/${path.replaceAll("\\", "/")}`,
  );

/** The files of all pages that are mostly text, by the address of the page. */
const TEXTS = new Map([
  ...DOCS.map(({ slug }) => [docPath(slug), `apps/web/content/docs/${slug}.mdx`] as const),
  ...["security", "terms", "privacy"].map((name) => [`/${name}`, `apps/web/app/(site)/${name}/page.tsx`] as const),
]);
/** Every page of the site. Folders in parentheses aren't part of an address. */
const PAGES = filesIn("app")
  .filter((file) => file.endsWith("/page.tsx"))
  .map((file) => `/${file.split("/").slice(3, -1).join("/")}`.replace(/\/\([^)]+\)/g, "") || "/");

/** The IDs that a link can lead to in one of the texts. */
function headingsIn(file: string): string[] {
  const text = read(file);
  if (file.endsWith(".tsx")) return [...text.matchAll(/<Section\b[^>]*\bid="([^"]+)"/g)].map(([, id = ""]) => id);
  const headings = text.replace(/^```.*?^```$/gms, "").matchAll(/^###? (.+)$/gm);
  return [...headings].map(([, words = ""]) => headingId(words));
}

/** Says what is wrong with a link from one page to another, such as "/docs/api#errors". */
function problemsWith(link: string, from: string): string[] {
  const [path = "", heading] = link.split("#");
  const page = path || from;
  const text = TEXTS.get(page);
  if (!text && !PAGES.includes(page)) return [`${link} leads nowhere`];
  if (heading === undefined || (text && headingsIn(text).includes(heading))) return [];
  return [`${link} leads to no heading`];
}

describe("the docs", () => {
  it("have a file for each page of the list, and no others", () => {
    const files = readdirSync(new URL("apps/web/content/docs", REPO)).filter((name) => name.endsWith(".mdx"));
    expect(files.toSorted()).toEqual(DOCS.map(({ slug }) => `${slug}.mdx`).toSorted());
  });

  it("are linked correctly from the rest of the site", () => {
    const problems = ["app", "components", "lib"]
      .flatMap(filesIn)
      .filter((file) => /\.tsx?$/.test(file) && !file.endsWith(".test.ts"))
      .flatMap((file) => {
        const links = read(file).matchAll(/["'`](\/(?:docs|security|terms|privacy)(?:\/[\w-]+)?(?:#[\w-]+)?)["'`]/g);
        return [...links].flatMap(([, link = ""]) => problemsWith(link, "").map((problem) => `${file}: ${problem}`));
      });
    expect(problems).toEqual([]);
  });
});

describe.each([...TEXTS])("the page %s", (page, file) => {
  const text = read(file);

  it("only links to pages and headings that exist", () => {
    // Markdown has [words](link), and the pages have href="link" or href={"link" as Route}.
    const links = [...text.matchAll(/\]\(([^)\s]+)\)|\bhref=\{?"([^"]+)"/g)].map(([, a, b]) => a ?? b ?? "");
    const inside = links.filter((link) => /^[/#]/.test(link));
    expect(inside.flatMap((link) => problemsWith(link, page))).toEqual([]);
  });

  it("only links to files of the repository that exist", () => {
    const paths = [
      ...text.matchAll(/\$REPO\/(?:blob|tree)\/main\/([^)]+)\)/g),
      ...text.matchAll(/repoUrl\}\/(?:blob|tree|commits)\/main\/([^`$]+)`/g),
      ...text.matchAll(/inRepo\("([^"]+)"\)/g),
    ].map(([, path = ""]) => path);
    expect(paths.filter((path) => !existsSync(new URL(path, REPO)))).toEqual([]);
  });

  it("gives each heading an ID of its own", () => {
    const headings = headingsIn(file);
    expect(headings).not.toEqual([]);
    expect(headings).toEqual([...new Set(headings)]);
  });
});
