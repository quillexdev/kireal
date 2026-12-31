import type { ReactNode } from "react";
import { WhenSiteOpen } from "@/components/site/when-site-open";

export default function OpenLayout({ children }: { children: ReactNode }) {
  return <WhenSiteOpen>{children}</WhenSiteOpen>;
}
