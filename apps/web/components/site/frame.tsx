import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { Toasts } from "@/components/ui/toast";
import { isPreview, PREVIEW_COOKIE } from "@/lib/preview";
import { earlyConfig } from "@/lib/server";
import { isProduction, networkName } from "@/lib/site";
import { Footer } from "./footer";
import { Header } from "./header";
import { Providers } from "./providers";

/** The header and the footer around every page. */
export async function Frame({ children }: { readonly children: ReactNode }) {
  const [config, jar] = await Promise.all([earlyConfig(), cookies()]);
  return (
    <Providers config={config} preview={isPreview(jar.get(PREVIEW_COOKIE)?.value)}>
      <div className="flex min-h-dvh flex-col">
        {!isProduction && (
          <aside aria-label="Network" className="sheet pt-2 text-13 text-muted">
            {networkName}. Coins here have no value.
          </aside>
        )}
        <Header />
        <main id="main" tabIndex={-1} className="flex-1">
          {children}
        </main>
        <Footer />
      </div>
      <Toasts />
    </Providers>
  );
}
