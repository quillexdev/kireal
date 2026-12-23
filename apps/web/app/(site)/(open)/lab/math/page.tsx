import type { Metadata } from "next";
import Link from "next/link";
import { MathExplorer } from "@/components/labs/math-explorer";
import { Section } from "@/components/ui/section";
import { verdict } from "@/lib/verdict";

export const metadata: Metadata = {
  title: "Math explorer",
  description:
    "The formulas behind Kireal's reports, launch curves and vesting. Try them with your own numbers in your browser.",
  alternates: { canonical: "/lab/math" },
};

export default function Page() {
  const isAnyProved = verdict.properties.some(({ status }) => status === "proved");
  return (
    <div className="sheet pt-8 pb-12 sm:pt-12">
      <h1 className="text-22">Math explorer</h1>
      <MathExplorer properties={verdict.properties} />
      <Section title={isAnyProved ? "What Tested and Proved mean" : "What Tested means"}>
        <p className="measure">
          Kireal has a second engine, a separate program that has to get the same result before a report is published.
          The statements below the formulas are about that engine. Tested means that a computer tried many cases and
          found none where the statement is wrong.
          {isAnyProved && " Proved means that it's shown for every possible case."}
        </p>
        <Link href="/security#how-a-report-is-checked" className="link mt-2 inline-flex min-h-11 items-center">
          See how a report is checked
        </Link>
      </Section>
    </div>
  );
}
