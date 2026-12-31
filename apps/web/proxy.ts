import { type NextRequest, NextResponse } from "next/server";
import { site } from "./lib/site";

/** Everything that a page may load or talk to. Each page gets its own nonce, so only Kireal's own scripts run. */
function policyFor(path: string, nonce: string): string {
  // On /verify people read the chain through a node of their choice. That page never loads any code for wallets.
  const connect = `${path === "/verify" ? "https: " : ""}${site.apiUrl} ${site.rpcUrl}`;
  return [
    "default-src 'none'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
    `style-src 'self' 'nonce-${nonce}'`,
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "manifest-src 'self'",
    "worker-src 'self' blob:",
    `connect-src 'self' ${connect}`,
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "upgrade-insecure-requests",
  ].join("; ");
}

export function proxy(request: NextRequest): NextResponse {
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
  const policy = policyFor(request.nextUrl.pathname, nonce);
  // Next.js finds the nonce in this header, and adds it to its own scripts.
  const headers = new Headers(request.headers);
  headers.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", policy);
  return response;
}

export const config = {
  matcher: [
    {
      source: "/((?!_next/static|_next/image|icons/|favicon.ico|icon.svg|robots.txt|sitemap.xml).*)",
      // What the router fetches ahead only becomes a part of a page that already has its policy. A browser that loads a
      // page ahead shows it later, so that one needs a policy like any other.
      missing: [{ type: "header", key: "next-router-prefetch" }],
    },
  ],
};
