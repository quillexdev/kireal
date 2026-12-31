import type { MetadataRoute } from "next";
import { DOCS, docPath } from "../content/docs";
import { earlyConfig } from "../lib/server";
import { isSiteOpen, site } from "../lib/site";

/** It has to change when the site opens, and that isn't a new version. */
export const dynamic = "force-dynamic";

const ALWAYS_OPEN = ["/security", "/terms", "/privacy", ...DOCS.map(({ slug }) => docPath(slug))];
/** Until the site opens, these say so, and that's nothing for a search engine. */
const LATER = ["/", "/locks", "/locks/new", "/lab/curve", "/lab/vesting", "/lab/math", "/verify", "/status"];

/** Pages about one token, report or lock aren't here, because there's no end to them. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const pages = isSiteOpen(await earlyConfig()) ? [...LATER, ...ALWAYS_OPEN] : ALWAYS_OPEN;
  return pages.map((path) => ({ url: `${site.url}${path}` }));
}
