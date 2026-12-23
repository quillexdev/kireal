"use client";

import Form from "next/form";
import Link from "next/link";
import { useEffect, useRef } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { later } from "@/components/ui/later";
import { Section } from "@/components/ui/section";
import { EmptyState, ErrorState } from "@/components/ui/states";
import { getJson, type LockFilter, type Page, paths, type TokenRef } from "@/lib/api";
import { countText, plural } from "@/lib/format";
import { LOCKS_SHOWN, type LockPage, MAX_SEARCH } from "@/lib/locks";
import { useQuery } from "@/lib/query";
import { LockList, useLocks } from "./lock-list";
import { WhenOpen } from "./when-open";

/** The API finds at most this many tokens. */
const MAX_TOKENS = 20;

const YourLocks = later(() => import("./your-locks").then((module) => module.YourLocks));

interface LocksPageProps {
  /** What somebody searches for. Empty if they only look around. */
  readonly search: string;
  /** Which locks that means. Null if it's a name, because the tokens with that name have to be found first. */
  readonly filters: readonly LockFilter[] | null;
  /** The first of these locks, if the server already knew them. */
  readonly first: LockPage | null;
}

export const LocksPage = (props: LocksPageProps) => (
  <WhenOpen>
    <Locks {...props} />
  </WhenOpen>
);

/** The tokens with a name. */
function useTokens(name: string | null) {
  return useQuery({
    queryKey: ["search", name],
    queryFn: ({ signal }) => getJson<Page<TokenRef>>(paths.search(name ?? ""), { signal }),
    enabled: name !== null,
    staleTime: 30_000,
  });
}

function Locks({ search, filters: known, first }: LocksPageProps) {
  const isSearch = search !== "";
  const tokens = useTokens(known ? null : search.toLowerCase());
  const named = tokens.data?.items;
  const filters = known ?? named?.map(({ address }) => ({ token: address })) ?? [];
  const list = useLocks(filters, { limit: LOCKS_SHOWN, first, enabled: filters.length > 0 });
  const count = list.locks?.length ?? 0;
  const isEmpty = named?.length === 0 || list.locks?.length === 0;
  // Links and the Back button bring another search too, and the field has to show it. It isn't replaced, because it may
  // have the focus. After somebody's own search it stays as it is, because they may already be typing the next one.
  const form = useRef<HTMLFormElement>(null);
  const shown = useRef(search);
  useEffect(() => {
    if (shown.current !== search) form.current?.reset();
    shown.current = search;
  }, [search]);
  return (
    <div className="sheet pt-10 pb-12 sm:pt-18">
      <h1 className="text-42 tracking-[-0.025em] sm:text-64">Locks</h1>
      <p className="measure mt-5 text-17 text-muted sm:text-22">
        These tokens are released on a schedule that nobody can change, including whoever locked them.
      </p>
      {/* An empty list has this button too, in the middle of the page. */}
      {(isSearch || !isEmpty) && (
        <div className="mt-8">
          <ButtonLink href="/locks/new" variant="primary">
            Create a lock
          </ButtonLink>
        </div>
      )}
      <div className="mt-12 sm:mt-14">
        <Section title="Find locks">
          <search>
            <Form
              ref={form}
              action="/locks"
              scroll={false}
              onSubmit={(event) => {
                shown.current = String(new FormData(event.currentTarget).get("q")).trim();
              }}
              className="flex max-w-[40rem] flex-col gap-3 sm:flex-row sm:items-end"
            >
              <Field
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
          {/* It's here before anybody searches, because a text that comes together with its region isn't read out. */}
          <div role="status" className={isSearch ? "mt-8 min-h-6" : ""}>
            {isSearch && isEmpty && (
              <EmptyState key={search} title="No locks found.">
                {whyNone(named?.length)}
              </EmptyState>
            )}
            {isSearch && count > 0 && (
              <p key={search} className="measure text-15 text-muted">
                {list.hasMore ? `More than ${countText(count)} locks found.` : `${plural(count, "lock")} found.`}
                {named && " Anyone can give a token any name, so compare the address."}
              </p>
            )}
          </div>
          {isSearch && (
            // The results push the footer down, so it isn't in view before them.
            <div className="mt-3 min-h-[50dvh]">
              {tokens.error && !named ? (
                <ErrorState error={tokens.error} onRetry={() => void tokens.refetch()} />
              ) : (
                !isEmpty && <LockList list={list} caption="Locks that were found" />
              )}
              <Link href="/locks" scroll={false} className="link mt-5 inline-flex min-h-11 items-center text-15">
                Show the newest locks
              </Link>
            </div>
          )}
        </Section>
        {!isSearch && (
          <>
            <YourLocks />
            <Section title="Newest locks">
              <LockList list={list} caption="Newest locks">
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

/** Why a search found no locks. `named` is how many tokens have the name, if it was a name. */
function whyNone(named: number | undefined): string {
  if (named === undefined) return "This address isn't the token, the beneficiary or the creator of any lock.";
  if (named === 0) return "Kireal doesn't know a token with this name. Try its address.";
  if (named === 1) return "Nobody has locked the token with this name.";
  if (named < MAX_TOKENS) return "Nobody has locked any of the tokens with this name.";
  return `Nobody has locked any of the first ${MAX_TOKENS} tokens with this name. Try the token's address.`;
}
