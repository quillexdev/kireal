import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { ButtonLink } from "@/components/ui/button";
import { isPreview, PREVIEW_COOKIE } from "@/lib/preview";
import { earlyConfig } from "@/lib/server";

/**
 * Until production opens, only the docs and the pages about safety and rules are there. Kireal's own tests already see
 * everything, because the site only opens after they have passed.
 */
export default async function OpenLayout({ children }: { children: ReactNode }) {
  const config = await earlyConfig();
  if (!config || config.siteOpen || isPreview((await cookies()).get(PREVIEW_COOKIE)?.value)) return children;
  return (
    <div className="sheet py-18 sm:py-30">
      <h1 className="text-42 sm:text-64">Kireal opens soon.</h1>
      <div className="mt-10 flex flex-wrap gap-3">
        <ButtonLink href="/docs">Docs</ButtonLink>
        <ButtonLink href="/security">Security</ButtonLink>
      </div>
    </div>
  );
}
