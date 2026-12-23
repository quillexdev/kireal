import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { site } from "@/lib/site";
import { THEME_COOKIE, themeFrom } from "@/lib/theme";
import "./globals.css";

const instrument = localFont({
  src: "../assets/fonts/instrument-sans.woff2",
  weight: "400 700",
  variable: "--font-instrument",
  display: "swap",
});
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
  return (
    <html lang="en" data-theme={theme ?? undefined} className={`${instrument.variable} ${jetbrains.variable}`}>
      <body>{children}</body>
    </html>
  );
}
