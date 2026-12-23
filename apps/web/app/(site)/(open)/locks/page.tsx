import type { Metadata } from "next";
import { LocksPage } from "@/components/locks/locks-page";
import { type Lock, type LockFilter, type Page, paths } from "@/lib/api";
import { LOCKS_SHOWN, type LockPage, MAX_SEARCH, mergeLocks } from "@/lib/locks";
import { isAddress } from "@/lib/schedules";
import { early } from "@/lib/server";

export const metadata: Metadata = {
  title: "Locks",
  description: "Tokens that are released on a schedule that nobody can change, including whoever locked them.",
  alternates: { canonical: "/locks" },
};

/** An address can be a token, a beneficiary or a creator. Any other text can only be the name of tokens. */
function filtersOf(search: string): LockFilter[] | null {
  if (search === "") return [{}];
  if (!isAddress(search)) return null;
  const address = search.toLowerCase();
  return [{ token: address }, { beneficiary: address }, { creator: address }];
}
async function firstOf(filters: readonly LockFilter[]): Promise<LockPage | null> {
  const lists = await Promise.all(
    filters.map(async (filter) => {
      const page = await early<Page<Lock>>(paths.locks({ ...filter, limit: LOCKS_SHOWN }));
      return page && { filter, page };
    }),
  );
  return lists.every((list) => list !== null) ? mergeLocks(lists) : null;
}

export default async function LocksRoute({ searchParams }: PageProps<"/locks">) {
  const { q } = await searchParams;
  const search = typeof q === "string" ? q.trim().slice(0, MAX_SEARCH) : "";
  const filters = filtersOf(search);
  return <LocksPage search={search} filters={filters} first={filters && (await firstOf(filters))} />;
}
