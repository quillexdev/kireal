"use client";

import Form from "next/form";
import Link from "next/link";
import { Button, ButtonLink } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { later } from "@/components/ui/later";
import { Section } from "@/components/ui/section";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/states";
import { getJson, type Lock, type LockFilter, type Page, paths, type TokenRef } from "@/lib/api";
import { countText, plural } from "@/lib/format";
import { LOCKS_SHOWN, MAX_SEARCH } from "@/lib/locks";
import { useQuery } from "@/lib/query";
import { isAddress } from "@/lib/schedules";
import { LockList, useLocks } from "./lock-list";
import { WhenOpen } from "./when-open";

/** The API finds at most this many tokens. */
const MAX_TOKENS = 20;

const YourLocks = later(() => import("./your-locks").then((module) => module.YourLocks));

interface LocksPageProps {
  /** What somebody searches for. Empty if they only look around. */
  readonly search: string;
  readonly newest: Page<Lock> | null;
}

export const LocksPage = (props: LocksPageProps) => (
  <WhenOpen>
    <Locks {...props} />
  </WhenOpen>
);

function Locks({ search, newest: first }: LocksPageProps) {
  const newest = useLocks([{}], { limit: LOCKS_SHOWN, first, enabled: search === "" });
  const isEmpty = newest.locks?.length === 0;
  return (
    <div className="sheet pt-10 pb-12 sm:pt-18">
      <h1 className="text-42 tracking-[-0.025em] sm:text-64">Locks</h1>
      <p className="measure mt-5 text-17 text-muted sm:text-22">
        These tokens are released on a schedule that nobody can change, including whoever locked them.
      </p>
      {/* An empty list has this button too, in the middle of the page. */}
      {!isEmpty && (
        <div className="mt-8">
          <ButtonLink href="/locks/new" variant="primary">
            Create a lock
          </ButtonLink>
        </div>
      )}
      <div className="mt-12 sm:mt-14">
        <Section title="Find locks">
          <search>
            <Form action="/locks" scroll={false} className="flex max-w-[40rem] flex-col gap-3 sm:flex-row sm:items-end">
              <Field
                key={search}
                label="Token, beneficiary or creator"
                name="q"
                defaultValue={search}
                maxLength={MAX_SEARCH}
                placeholder="0x… or a token's symbol"
                autoCapitalize="none"
                enterKeyHint="search"
                className="min-w-0 flex-1"
              />
              <Button type="submit">Search</Button>
            </Form>
          </search>
          {search !== "" && (
            <div className="mt-8">
              <Results key={search} search={search} />
              <Link href="/locks" scroll={false} className="link mt-5 inline-flex min-h-11 items-center text-15">
                Show the newest locks
              </Link>
            </div>
          )}
        </Section>
        {search === "" && (
          <>
            <YourLocks />
            <Section title="Newest locks">
              <LockList list={newest} caption="Newest locks">
                <EmptyState
                  title="No locks yet."
                  action={
                    <ButtonLink href="/locks/new" variant="primary">
                      Create a lock
                    </ButtonLink>
                  }
                >
                  Lock tokens on a schedule that nobody can change, including you.
                </EmptyState>
              </LockList>
            </Section>
          </>
        )}
      </div>
    </div>
  );
}

/** An address can be a token, a beneficiary or a creator. Any other text can only be the name of tokens. */
function Results({ search }: { readonly search: string }) {
  const isExact = isAddress(search);
  const { data, error, refetch } = useQuery({
    queryKey: ["search", search.toLowerCase()],
    queryFn: ({ signal }) => getJson<Page<TokenRef>>(paths.search(search), { signal }),
    enabled: !isExact,
    staleTime: 30_000,
  });
  if (isExact) {
    const address = search.toLowerCase();
    return (
      <Found filters={[{ token: address }, { beneficiary: address }, { creator: address }]}>
        This address isn't the token, the beneficiary or the creator of any lock.
      </Found>
    );
  }
  if (!data) {
    return error ? <ErrorState error={error} onRetry={() => void refetch()} /> : <Skeleton className="h-9 w-full" />;
  }
  if (data.items.length === 0) {
    return (
      <EmptyState title="No locks found.">Kireal doesn't know a token with this name. Try its address.</EmptyState>
    );
  }
  return (
    <Found filters={data.items.map(({ address }) => ({ token: address }))} byName>
      {data.items.length < MAX_TOKENS
        ? `Nobody has locked ${data.items.length === 1 ? "the token" : "any of the tokens"} with this name.`
        : `Nobody has locked any of the first ${MAX_TOKENS} tokens with this name. Try the token's address.`}
    </Found>
  );
}

function Found({
  filters,
  byName = false,
  children,
}: {
  readonly filters: readonly LockFilter[];
  readonly byName?: boolean;
  readonly children: string;
}) {
  const list = useLocks(filters, { limit: LOCKS_SHOWN });
  const count = list.locks?.length ?? 0;
  return (
    <>
      <p role="status" className="measure mb-3 text-15 text-muted">
        {count > 0 && (list.hasMore ? `More than ${countText(count)} locks found.` : `${plural(count, "lock")} found.`)}
        {count > 0 && byName && " Anyone can give a token any name, so compare the address."}
      </p>
      <LockList list={list} caption="Locks that were found">
        <EmptyState title="No locks found.">{children}</EmptyState>
      </LockList>
    </>
  );
}
