import type { MetadataRoute } from "next";
import { DOCS, docPath } from "@/content/docs";
import { site } from "@/lib/site";

const PAGES = [
  "/",
  "/locks",
  "/locks/new",
  "/lab/curve",
  "/lab/vesting",
  "/lab/math",
  "/verify",
  "/security",
  "/status",
  "/terms",
  "/privacy",
];

/** Pages about one token, report or lock aren't here, because there's no end to them. */
export default function sitemap(): MetadataRoute.Sitemap {
  return [...PAGES, ...DOCS.map(({ slug }) => docPath(slug))].map((path) => ({ url: `${site.url}${path}` }));
}
