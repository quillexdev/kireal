import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/states";
import { momentText } from "@/lib/format";
import type { Live } from "./use-live";

/** Holds the place of the numbers until the first answer. It fills the screen, so that the footer doesn't jump then. */
export const Loading = () => (
  <div className="mt-12 flex min-h-dvh flex-col gap-3 sm:mt-14">
    <Skeleton className="h-7 w-full" />
    <Skeleton className="h-7 w-full" />
    <Skeleton className="h-7 w-full" />
  </div>
);

/** Stands where the numbers were, until the server answers again. */
export function NoAnswer({ live }: { readonly live: Live<unknown> }) {
  return (
    <div className="mt-8">
      <Button onClick={live.askAgain} busy={live.isAsking}>
        Try again
      </Button>
      <p className="mt-4 text-15 text-muted">
        This page keeps asking.
        {live.lastAnswer !== null && ` The last answer came on ${momentText(live.lastAnswer)}.`}
      </p>
    </div>
  );
}
