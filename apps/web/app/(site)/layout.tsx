import type { ReactNode } from "react";
import { Footer } from "@/components/site/footer";
import { Header } from "@/components/site/header";
import { Providers } from "@/components/site/providers";
import { earlyConfig } from "@/lib/server";

export default async function SiteLayout({ children }: { children: ReactNode }) {
  const config = await earlyConfig();
  return (
    <Providers config={config}>
      <div className="flex min-h-dvh flex-col">
        <Header />
        <main id="main" tabIndex={-1} className="flex-1">
          {children}
        </main>
        <Footer />
      </div>
    </Providers>
  );
}
