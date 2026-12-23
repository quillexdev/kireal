"use client";

import Link from "next/link";
import { type ReactNode, useState } from "react";
import { Amount } from "@/components/ui/amount";
import { Button } from "@/components/ui/button";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { DataTable } from "@/components/ui/table";
import { getJson, type Lock, type LockFilter, type Page, paths } from "@/lib/api";
import { dayText, formatRatio, momentText, shortHex } from "@/lib/format";
import { type LockPage, type LockQuestion, mergeLocks, unitOf } from "@/lib/locks";
import { useQuery } from "@/lib/query";

async function load({ filters, cursor }: LockQuestion, limit: number, init?: RequestInit): Promise<LockPage> {
  const lists = filters.map(async (filter) => ({
    filter,
    page: await getJson<Page<Lock>>(paths.locks({ ...filter, limit, cursor }), init),
  }));
  return mergeLocks(await Promise.all(lists));
}

interface LocksOptions {
  readonly limit: number;
  /** What the server already knew. */
  readonly first?: LockPage | null;
  readonly enabled?: boolean;
  /** How often to ask again, as long as nobody has asked for more. Otherwise the list stays as it was opened. */
  readonly everyMs?: number;
}
/** The newest locks that fit any of the filters, and more of them on demand. */
export function useLocks(filters: readonly LockFilter[], options: LocksOptions) {
  const { limit, first = null, enabled = true, everyMs } = options;
  const { data, error, refetch, setData } = useQuery<readonly LockPage[]>({
    queryKey: ["locks", filters, limit],
    queryFn: async ({ signal, previous = [] }) => {
      const pages: LockPage[] = [];
      let next: LockQuestion | null = { filters, cursor: null };
      // As many pages as before, so that a long list is still long when somebody comes back to it.
      while (next && pages.length < Math.max(1, previous.length)) {
        const page: LockPage = await load(next, limit, { signal });
        pages.push(page);
        next = page.next;
      }
      return pages;
    },
    enabled,
    refetchInterval: ({ state: { data } }) => (everyMs && (data?.length ?? 0) < 2 ? everyMs : false),
    ...(first && { initialData: [first], initialDataUpdatedAt: 0 }),
  });
  // After which pages somebody asked for more, and why that didn't work. It says nothing about any other list.
  const [added, setAdded] = useState<{ readonly after: readonly LockPage[]; readonly error: unknown } | null>(null);
  const adding = added?.after === data ? added : null;
  const next = data?.at(-1)?.next ?? null;
  const showMore = async () => {
    if (!data || !next) return;
    setAdded({ after: data, error: null });
    try {
      const page = await load(next, limit);
      // It follows these pages. A first page that is newer could end somewhere else, and locks would be missing.
      setData(() => [...data, page]);
    } catch (error) {
      setAdded({ after: data, error });
    }
  };
  return {
    locks: data?.flatMap(({ items }) => items),
    error,
    refetch,
    hasMore: next !== null,
    showMore,
    isAdding: adding !== null && adding.error === null,
    addError: adding?.error ?? null,
  };
}

interface LockListProps {
  readonly list: ReturnType<typeof useLocks>;
  readonly caption: string;
  /** Marks the locks that were offered to this address. */
  readonly account?: string;
  /** Who a lock belongs to, or who made it. */
  readonly who?: "beneficiary" | "creator";
  /** Stands here if there are none. */
  readonly children?: ReactNode;
}

export function LockList({ list, caption, account, who = "beneficiary", children }: LockListProps) {
  const { locks, error, refetch, hasMore, showMore, isAdding, addError } = list;
  if (!locks) {
    if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
    return (
      <div className="space-y-3">
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
      </div>
    );
  }
  if (locks.length === 0) return children;
  return (
    <div>
      <DataTable
        caption={caption}
        rows={locks}
        keyOf={({ id }) => id}
        columns={[
          {
            title: "Lock",
            head: true,
            render: ({ id, pendingBeneficiary }) => (
              <>
                {/* A list is long, and hardly anybody opens more than one of its locks. */}
                <Link
                  href={`/locks/${id}`}
                  prefetch={false}
                  className="link inline-flex min-h-11 items-center whitespace-nowrap sm:-my-3"
                >
                  Lock {id}
                </Link>
                {account && pendingBeneficiary === account && (
                  <span className="block font-normal text-13 sm:max-w-28">Offered to you, not accepted yet</span>
                )}
              </>
            ),
          },
          {
            title: "Token",
            render: ({ token }) => (
              <>
                <bdi>{token.symbol ?? "No symbol"}</bdi>{" "}
                <span className="whitespace-nowrap font-mono text-13 text-muted">{shortHex(token.address)}</span>
              </>
            ),
          },
          {
            title: who === "creator" ? "Created by" : "Beneficiary",
            render: (lock) => <span className="whitespace-nowrap font-mono text-13">{shortHex(lock[who])}</span>,
          },
          {
            title: "Amount",
            end: true,
            // The token's own column already says the unit.
            render: ({ token, total }) => <Amount value={total} unit={unitOf(token)} bare={token.decimals !== null} />,
          },
          { title: "Vested", end: true, render: ({ vested, total }) => formatRatio(BigInt(vested), BigInt(total)) },
          {
            title: "End",
            end: true,
            render: ({ end }) => (
              <time
                dateTime={new Date(end * 1_000).toISOString()}
                title={momentText(end)}
                className="whitespace-nowrap"
              >
                {dayText(end)}
              </time>
            ),
          },
        ]}
      />
      {/* If only a refresh failed, the list is still right. */}
      {addError !== null && (
        <div className="mt-5">
          <ErrorState error={addError} />
        </div>
      )}
      {hasMore && (
        <div className="mt-5">
          <Button onClick={() => void showMore()} busy={isAdding}>
            Show more
          </Button>
        </div>
      )}
    </div>
  );
}
