import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { cookies, headers } from "next/headers";
import type { ReactNode } from "react";
import { site } from "@/lib/site";
import { THEME_COOKIE, themeFrom } from "@/lib/theme";
import "./globals.css";

/**
 * The main font is part of globals.css, but the browser unpacks it beside its other work, and a slow phone would paint
 * the page before that and then break its lines again. So the page appears a few milliseconds later, with the font.
 * The code has no quotes and no arrows, because React would escape them.
 */
const WITH_FONT = [
  "document.documentElement.style.visibility = `hidden`",
  "document.fonts.load(`1em Instrument Sans`).finally(function () { document.documentElement.removeAttribute(`style`) })",
].join(";");

const jetbrains = localFont({
  src: "../assets/fonts/jetbrains-mono.woff2",
  weight: "100 800",
  variable: "--font-jetbrains",
  display: "swap",
  adjustFontFallback: false,
  // Only addresses and hashes use it.
  preload: false,
});

export const metadata: Metadata = {
  metadataBase: new URL(site.url),
  title: { default: "Kireal", template: "%s · Kireal" },
  description:
    "See what a token can actually be sold for. Kireal works out what the Uniswap pools on Robinhood Chain would really pay.",
  applicationName: "Kireal",
  // "./" is the address of whichever page inherits this.
  openGraph: { type: "website", siteName: "Kireal", locale: "en_US", url: "./" },
  twitter: { card: "summary_large_image" },
  formatDetection: { telephone: false, address: false, email: false },
};
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f1f3f6" },
    { media: "(prefers-color-scheme: dark)", color: "#0e1117" },
  ],
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const theme = themeFrom((await cookies()).get(THEME_COOKIE)?.value);
  const nonce = /'nonce-([^']+)'/.exec((await headers()).get("Content-Security-Policy") ?? "")?.[1];
  return (
    <html lang="en" data-theme={theme ?? undefined} className={jetbrains.variable}>
      <body>
        <script nonce={nonce}>{WITH_FONT}</script>
        {children}
      </body>
    </html>
  );
}
