import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { Toasts } from "@/components/ui/toast";
import { isPreview, PREVIEW_COOKIE } from "@/lib/preview";
import { knownConfig } from "@/lib/server";
import { isProduction, networkName } from "@/lib/site";
import { Footer } from "./footer";
import { Header } from "./header";
import { Providers } from "./providers";
import { SiteNotice } from "./site-notice";

interface FrameProps {
  /** No page has this address, so the server can't draw one again. */
  readonly isLost?: boolean;
  readonly children: ReactNode;
}

/** The header and the footer around every page. */
export async function Frame({ isLost = false, children }: FrameProps) {
  const [{ config, isOld }, jar] = await Promise.all([knownConfig(), cookies()]);
  return (
    <Providers config={config} isOld={isOld} isLost={isLost} preview={isPreview(jar.get(PREVIEW_COOKIE)?.value)}>
      <div className="flex min-h-dvh flex-col">
        <SiteNotice />
        {!isProduction && (
          <aside aria-label="Network" className="sheet pt-2 text-13 text-muted">
            {networkName}. Coins here have no value.
          </aside>
        )}
        <Header />
        <main id="main" tabIndex={-1} className="flex-1">
          {children}
        </main>
        <Footer config={config} />
      </div>
      <Toasts />
    </Providers>
  );
}
