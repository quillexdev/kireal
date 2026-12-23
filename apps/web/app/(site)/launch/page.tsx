import type { Launch } from "@kireal/service-shared/launch";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { paths } from "@/lib/api";
import { earlyOrMissing } from "@/lib/server";

// Next.js knows this value while it builds. With `isProduction` from lib/site.ts, this page's code would still be among
// the files of production.
const isHidden = process.env.NEXT_PUBLIC_APP_ENV === "production";

// In production, not even the title gives away that there is such a page elsewhere.
export const metadata: Metadata = isHidden
  ? {}
  : {
      title: "Launch",
      description: "How far the deployment of Kireal's contracts is, and what it needs next.",
      robots: { index: false, follow: false },
    };

/** For Kireal's owner. Nothing links to it, and nothing on it changes anything. */
export default async function Page() {
  if (isHidden) return notFound();
  const { LaunchPage } = await import("@/components/launch/launch-page");
  return <LaunchPage initial={await earlyOrMissing<Launch>(paths.launch(), 0)} />;
}
