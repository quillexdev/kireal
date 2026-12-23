import type { Metadata } from "next";
import Link from "next/link";
import { VestingLab } from "@/components/labs/vesting-lab";
import { Section } from "@/components/ui/section";

export const metadata: Metadata = {
  title: "Vesting lab",
  description: "Plan who gets tokens and when, and see how many of them are unlocked in every month.",
  alternates: { canonical: "/lab/vesting" },
};

export default function Page() {
  return (
    <div className="sheet pt-8 pb-12 sm:pt-12">
      <h1 className="text-22">Vesting lab</h1>
      <p className="measure mt-1 text-muted">
        Vesting means that people get their tokens bit by bit. Plan it for a team, for investors or for anyone else, and
        see how many tokens are unlocked at any time.
      </p>
      <VestingLab />
      <Section title="How it's worked out">
        <p className="measure">
          It's counted by the second, with the same formula as in Kireal's locks: amount × time since the start ÷ time
          from the start to the end. Before the cliff, the result is zero.
        </p>
        <Link href="/docs/locks" className="link mt-2 inline-flex min-h-11 items-center">
          Read how locks work
        </Link>
      </Section>
    </div>
  );
}
