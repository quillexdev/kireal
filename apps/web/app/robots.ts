import type { MetadataRoute } from "next";
import { isProduction, site } from "@/lib/site";

/** The test sites may be read, but a header on every page keeps them out of search engines. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: "/" },
    ...(isProduction && { sitemap: `${site.url}/sitemap.xml` }),
  };
}
