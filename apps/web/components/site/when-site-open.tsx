import type { ReactNode } from "react";
import { Skeleton } from "@/components/ui/states";
import { AlwaysOpen } from "./always-open";
import { IfOpen, NobodyKnows } from "./providers";

/** Fills the screen, so that the footer doesn't jump when the page comes. */
const Waiting = () => (
  <div className="sheet min-h-dvh pt-10 sm:pt-18">
    <Skeleton className="h-12 w-3/5" />
    <h1 className="mt-4 text-17 text-muted">Waiting for Kireal's server.</h1>
  </div>
);

const OpensSoon = () => (
  <div className="sheet py-18 sm:py-30">
    {/* A search engine would still show this sentence weeks after the opening. React puts it into the head. */}
    <meta name="robots" content="noindex" />
    <h1 className="text-42 tracking-[-0.025em] sm:text-64">Kireal opens soon.</h1>
    <div className="mt-10 flex flex-wrap gap-3">
      <AlwaysOpen />
    </div>
  </div>
);

/** Every page but the docs and those about security and rules stands in one of these. */
export const WhenSiteOpen = ({ children }: { readonly children: ReactNode }) => (
  <IfOpen closed={<OpensSoon />} unknown={<NobodyKnows waiting={<Waiting />} />}>
    {children}
  </IfOpen>
);
