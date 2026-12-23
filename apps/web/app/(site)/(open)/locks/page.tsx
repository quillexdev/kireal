import type { Metadata } from "next";
import { LocksPage } from "@/components/locks/locks-page";
import { type Lock, type Page, paths } from "@/lib/api";
import { LOCKS_SHOWN, MAX_SEARCH } from "@/lib/locks";
import { early } from "@/lib/server";

export const metadata: Metadata = {
  title: "Locks",
  description: "Tokens that are released on a schedule that nobody can change, including whoever locked them.",
  alternates: { canonical: "/locks" },
};

export default async function LocksRoute({ searchParams }: PageProps<"/locks">) {
  const { q } = await searchParams;
  const search = typeof q === "string" ? q.trim().slice(0, MAX_SEARCH) : "";
  const newest = search ? null : await early<Page<Lock>>(paths.locks({ limit: LOCKS_SHOWN }), 10);
  return <LocksPage search={search} newest={newest} />;
}
