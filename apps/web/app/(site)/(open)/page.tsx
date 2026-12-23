import type { Metadata } from "next";
import { HomePicture, RecentReports } from "@/components/report/home-reports";
import { TokenSearch } from "@/components/site/token-search";
import { Section } from "@/components/ui/section";
import { type Page, paths, type ReportItem } from "@/lib/api";
import { HOME_REPORTS } from "@/lib/report";
import { early } from "@/lib/server";

export const metadata: Metadata = {
  title: { absolute: "Kireal · See what a token can actually be sold for" },
  alternates: { canonical: "/" },
};

const STEPS = [
  [
    "Read every pool at one block",
    "Kireal finds the token's Uniswap v3 and v4 pools and copies their state, from two separate sources if both answer.",
  ],
  [
    "Set aside what can't be sold",
    "Burned tokens, tokens already in the pools, and locked tokens that haven't vested don't count.",
  ],
  ["Sell it, step by step", "Two engines run the same integer math as Uniswap's contracts, down to the last unit."],
  ["Check it against the chain", "Uniswap's own quoter prices the same sale at the same block."],
] as const;

export default async function Home() {
  const reports = await early<Page<ReportItem>>(paths.reports(HOME_REPORTS));
  return (
    <div className="sheet pt-10 pb-12 sm:pt-18">
      <h1 className="max-w-[17em] text-42 tracking-[-0.025em] sm:text-64">
        See what a token can actually be sold for.
      </h1>
      <p className="measure mt-5 text-17 text-muted sm:text-22">
        Market cap assumes everyone sells at the last price. Kireal works out what the pools would really pay.
      </p>
      <div className="mt-8 max-w-[46rem]">
        <TokenSearch large />
      </div>
      <div className="mt-14 mb-12 sm:mt-18">
        <HomePicture initial={reports} />
      </div>
      <Section title="How it's worked out">
        <ol className="grid gap-x-12 gap-y-8 sm:grid-cols-2">
          {STEPS.map(([title, text], index) => (
            <li key={title} className="grid grid-cols-[2rem_minmax(0,1fr)]">
              <span aria-hidden="true" className="text-22 text-muted">
                {index + 1}
              </span>
              <div>
                <h3 className="text-22">{title}</h3>
                <p className="mt-1 text-muted">{text}</p>
              </div>
            </li>
          ))}
        </ol>
      </Section>
      <RecentReports initial={reports} />
    </div>
  );
}
