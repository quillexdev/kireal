import type { Metadata } from "next";
import Link from "next/link";
import { CurveLab } from "@/components/labs/curve-lab";
import { Section } from "@/components/ui/section";

export const metadata: Metadata = {
  title: "Curve lab",
  description:
    "Enter the numbers of a launch curve and see its first and last price, what it would collect, and what every buy and sell would pay.",
  alternates: { canonical: "/lab/curve" },
};

export default function Page() {
  return (
    <div className="sheet pt-8 pb-12 sm:pt-12">
      <h1 className="text-22">Curve lab</h1>
      <p className="measure mt-1 text-muted">
        A launch curve sells a new token at a price that rises with every buy. Enter the numbers of a curve to see what
        it would collect, and what every trade would pay.
      </p>
      <CurveLab />
      <Section title="How it's worked out">
        <p className="measure">
          Every trade keeps the curve's ETH multiplied by its tokens the same. That's the constant product formula, x ×
          y = k, and the price is the ETH divided by the tokens.
        </p>
        <Link href="/docs/launch-curves" className="link mt-2 inline-flex min-h-11 items-center">
          Read how launch curves work
        </Link>
      </Section>
    </div>
  );
}
