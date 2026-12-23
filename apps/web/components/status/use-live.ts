import { useNow } from "@/components/ui/time";
import { ApiError, errorText } from "@/lib/errors";
import { useQuery } from "@/lib/query";

/** An answer that takes longer than this counts as none. */
const PATIENCE_MS = 8_000;
/** Seconds. It's longer than all tries together, so an answer only gets this old if the page was asleep. */
const OLD_AFTER = 60;

export interface Live<T> {
  readonly data: T | undefined;
  /** What's wrong if the server doesn't answer. What it said before may be wrong by now, so a page shouldn't show it. */
  readonly trouble: string | null;
  /** The page or the whole computer was asleep, and the next answer isn't here yet. */
  readonly isOld: boolean;
  /** Unix seconds. Null if there was no answer yet. */
  readonly lastAnswer: number | null;
  readonly isAsking: boolean;
  readonly askAgain: () => void;
}

/** The server is fine, but it has had enough questions from this address for a minute. */
const isTooMany = (error: Error) => error instanceof ApiError && error.code === "RATE_LIMITED";

/** What the server says now. It's asked again and again, and at once when somebody comes back to the page. */
export function useLive<T>(
  key: string,
  ask: (signal: AbortSignal) => Promise<T>,
  { everyMs, initial }: { readonly everyMs: number; readonly initial: T | null },
): Live<T> {
  const now = useNow();
  const { data, lastError, dataUpdatedAt, isFetching, refetch } = useQuery({
    queryKey: [key],
    queryFn: () => ask(AbortSignal.timeout(PATIENCE_MS)),
    ...(initial !== null && { initialData: initial }),
    refetchInterval: everyMs,
    // The next question comes soon anyway, and until these tries are over, the page can't say what's wrong.
    retry: 1,
    // Asks at once, because the browser's back button brings `initial` back from an earlier visit.
    staleTime: 0,
  });
  const lastAnswer = data === undefined ? null : Math.floor(dataUpdatedAt / 1_000);
  let trouble: string | null = null;
  if (lastError && !isTooMany(lastError)) trouble = "Kireal's server can't be reached.";
  else if (lastError && data === undefined) trouble = errorText(lastError);
  return {
    data,
    trouble,
    isOld: lastAnswer !== null && now - lastAnswer > OLD_AFTER,
    lastAnswer,
    isAsking: isFetching,
    askAgain: () => void refetch(),
  };
}
