import { fileURLToPath } from "node:url";
import createMDX from "@next/mdx";
import type { NextConfig } from "next";

const root = fileURLToPath(new URL("../..", import.meta.url));
const isProduction = process.env.NEXT_PUBLIC_APP_ENV === "production";

// The content security policy isn't here, because it has a new nonce for every page (proxy.ts).
const headers = [
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
  // A wallet may open a window of its own.
  { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
  ...(isProduction ? [] : [{ key: "X-Robots-Tag", value: "noindex, nofollow" }]),
];

const config: NextConfig = {
  poweredByHeader: false,
  typedRoutes: true,
  outputFileTracingRoot: root,
  turbopack: { root },
  transpilePackages: ["@kireal/engine", "@kireal/chain", "@kireal/service-shared"],
  headers: async () => [{ source: "/:path*", headers }],
  // A build takes a few seconds longer, and every page loads 1.5 KB less.
  experimental: { turbopackMinifyBeforeChunking: false },
};

const withMDX = createMDX({ options: { remarkPlugins: [["remark-gfm", {}]] } });

export default withMDX(config);
