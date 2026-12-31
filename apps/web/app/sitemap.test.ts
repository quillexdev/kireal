import { readdirSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../lib/api";

const api = vi.hoisted(() => {
  const address = `0x${"1".repeat(40)}`;
  // The real file about the site needs the variables of a build.
  Object.assign(process.env, {
    NEXT_PUBLIC_APP_ENV: "production",
    NEXT_PUBLIC_CHAIN_ID: "4663",
    NEXT_PUBLIC_SITE_URL: "https://site.example",
    NEXT_PUBLIC_API_URL: "https://api.example",
    NEXT_PUBLIC_RPC_URL: "https://rpc.example",
    NEXT_PUBLIC_REPO_URL: "https://repo.example",
    NEXT_PUBLIC_MATH_ADDRESS: address,
    NEXT_PUBLIC_LOCKS_ADDRESS: address,
    NEXT_PUBLIC_REPORTS_ADDRESS: address,
  });
  return { config: null as Pick<Config, "siteOpen"> | null };
});
vi.mock("../lib/server", () => ({ earlyConfig: async () => api.config }));

/** The addresses of all pages in a folder. Pages about one token, report or lock have a variable part. */
const pagesIn = (folder: string) =>
  readdirSync(new URL(folder, import.meta.url), { recursive: true, encoding: "utf8" })
    .map((path) => `/${path.replaceAll("\\", "/")}`)
    .filter((path) => path.endsWith("/page.tsx") && !path.includes("["))
    .map((path) => path.replace(/\/\([^)]+\)/g, "").slice(0, -"/page.tsx".length) || "/");

async function namesOf(config: typeof api.config): Promise<string[]> {
  api.config = config;
  const { default: sitemap } = await import("./sitemap");
  return (await sitemap()).map(({ url }) => new URL(url).pathname);
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("the sitemap", () => {
  const always = expect.arrayContaining(["/docs", "/docs/api", "/security", "/terms", "/privacy"]);

  it("names every page of an open site", async () => {
    const names = await namesOf({ siteOpen: true });
    expect(names).toEqual(always);
    // Only the launch page of the test networks isn't for search engines.
    const pages = pagesIn("./(site)").filter((page) => page !== "/launch");
    expect(names.filter((name) => !name.startsWith("/docs/")).toSorted()).toEqual(pages.toSorted());
    expect(names).toEqual([...new Set(names)]);
  });

  it("leaves out everything that isn't open yet, also while nobody knows", async () => {
    const later = pagesIn("./(site)/(open)");
    expect(later).toContain("/verify");
    for (const config of [{ siteOpen: false }, null]) {
      const names = await namesOf(config);
      expect(names).toEqual(always);
      expect(names.filter((name) => later.includes(name))).toEqual([]);
    }
  });

  it("has all pages on a test network, even if its API doesn't answer", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_ENV", "staging");
    expect(await namesOf(null)).toEqual(expect.arrayContaining(["/", "/locks", "/docs"]));
  });
});
