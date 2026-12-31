import Link from "next/link";
import { ButtonLink } from "@/components/ui/button";
import { Notice } from "@/components/ui/states";
import { PAUSED } from "./pause";

/** Stands in place of the form while new locks are paused. */
export const PausedPage = () => (
  <div className="sheet py-18 sm:py-30">
    <h1 className="max-w-[20em] text-30 tracking-[-0.015em] sm:text-42">{PAUSED}</h1>
    <p className="measure mt-4 text-17 text-muted sm:text-22">
      We're looking into a problem. Existing locks work as before, and whatever has vested can be released.
    </p>
    <div className="mt-8">
      <ButtonLink href="/locks" variant="primary">
        See existing locks
      </ButtonLink>
    </div>
  </div>
);

/** The same for somebody who has already filled in the form. */
export const PausedNotice = () => (
  <Notice>
    <p className="font-medium">{PAUSED}</p>
    <p className="mt-1">
      We're looking into a problem.{" "}
      <Link href="/locks" className="link">
        Existing locks
      </Link>{" "}
      work as before, and whatever has vested can be released. What you've filled in stays here.
    </p>
  </Notice>
);
