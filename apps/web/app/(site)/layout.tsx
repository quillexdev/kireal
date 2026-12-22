import type { ReactNode } from "react";
import { Frame } from "@/components/site/frame";

export default function SiteLayout({ children }: { children: ReactNode }) {
  return <Frame>{children}</Frame>;
}
