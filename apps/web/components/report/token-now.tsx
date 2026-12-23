"use client";

import { Section } from "@/components/ui/section";
import type { Report, Token } from "@/lib/api";
import { History } from "./history";
import { Unlocks } from "./unlocks";

/** What a report can't say, because it changes: the unlocks that come next, and the reports before this one. */
export const TokenNow = ({ token, report }: { readonly token: Token; readonly report: Report }) => (
  <>
    <Section title="Unlocks in the next 90 days">
      <Unlocks token={token} report={report} />
    </Section>
    <History address={report.token.address} quote={report.quote.asset} />
  </>
);
