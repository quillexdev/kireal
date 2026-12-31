import type { IncomingHttpHeaders } from "node:http";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { describe, expect, it, vi } from "vitest";
import { config } from "./proxy";

// The real file needs the variables of a build.
vi.mock("./lib/site", () => ({ site: { apiUrl: "https://api.example", rpcUrl: "https://rpc.example" } }));

const hasPolicy = (path: string, headers: IncomingHttpHeaders = {}) =>
  unstable_doesMiddlewareMatch({ config, url: `https://site.example${path}`, headers });

describe("the content security policy", () => {
  it("comes with every page, also with one that a browser loads ahead", () => {
    for (const path of ["/", "/locks", "/verify", "/docs/api", `/t/0x${"1".repeat(40)}`, "/nowhere"]) {
      expect(hasPolicy(path), path).toBe(true);
      expect(hasPolicy(path, { purpose: "prefetch" }), path).toBe(true);
      expect(hasPolicy(path, { "sec-purpose": "prefetch;prerender" }), path).toBe(true);
    }
  });

  it("isn't needed for files, and for what only becomes a part of a page", () => {
    for (const path of ["/_next/static/chunks/a.js", "/icons/192.png", "/robots.txt", "/sitemap.xml"]) {
      expect(hasPolicy(path), path).toBe(false);
    }
    expect(hasPolicy("/locks", { "next-router-prefetch": "1" })).toBe(false);
  });
});
