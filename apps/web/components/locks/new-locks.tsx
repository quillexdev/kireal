"use client";

import Link from "next/link";
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useConfig } from "@/components/site/providers";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CopyTextButton } from "@/components/ui/copy";
import { Field } from "@/components/ui/field";
import { later } from "@/components/ui/later";
import { Section } from "@/components/ui/section";
import { ErrorState, Notice, Skeleton } from "@/components/ui/states";
import { useNow } from "@/components/ui/time";
import { getJson, type Page, paths, type TokenRef } from "@/lib/api";
import { plural } from "@/lib/format";
import { useQuery } from "@/lib/query";
import { EMPTY_ROW, isAddress, isBlank, MAX_BATCH, type Row, readRows, writeRows } from "@/lib/schedules";
import { site } from "@/lib/site";
import { pack, unpack, useUrlState } from "@/lib/url-state";
import type { LockToken } from "./create-locks";
import { type CreatedLock, CreatedLocks, linksTo } from "./created-locks";
import { batchSizeOf, checkLines, linesText } from "./lines";
import { PausedNotice, PausedPage } from "./paused";
import { ScheduleTable } from "./schedule-table";
import { WhenOpen } from "./when-open";

const Review = later(() => import("./review").then((module) => module.Review), <Skeleton className="h-80 w-full" />);
const CreateLocks = later(
  () => import("./create-locks").then((module) => module.CreateLocks),
  <Skeleton className="h-11 w-40" />,
);
const WalletBalance = later(() => import("./create-locks").then((module) => module.WalletBalance));

export const NewLocks = () => (
  <WhenOpen>
    <Creation />
  </WhenOpen>
);

/** What stands in the URL after #. A reload brings it back. */
interface Kept {
  readonly token: string;
  readonly rows: string;
  /** "1" from the moment when the wallet is asked to lock these lines until it's known whether it did. */
  readonly asked: string;
}
const NOTHING: Kept = { token: "", rows: "", asked: "" };
const keep = (token: string, rows: readonly Row[], wasAsked: boolean): Kept => {
  const isEmpty = rows.every(isBlank);
  return {
    token: token.trim(),
    rows: isEmpty ? "" : pack(writeRows(rows)),
    asked: wasAsked && !isEmpty ? "1" : "",
  };
};

/** What is on the page right now. */
interface Draft {
  /** What was written into the URL for it. Anything else there means that somebody opened a link. */
  readonly kept: Kept;
  readonly token: string;
  readonly rows: readonly Row[];
  /** So many lines before these are locks now. */
  readonly done: number;
  /** Whether a link brought the lines. */
  readonly isLinked: boolean;
  /** Whether somebody left this page while the wallet was asking. The lines could be locks by now. */
  readonly wasAsked: boolean;
  /** Whether the box is ticked. It only counts for these lines, and not for those of the next link. */
  readonly isAgreed: boolean;
}
function readDraft(kept: Kept): Draft {
  const rows = readRows(unpack(kept.rows));
  const isLinked = rows.length > 0;
  return {
    kept,
    token: kept.token,
    rows: isLinked ? rows : [EMPTY_ROW],
    done: 0,
    isLinked,
    wasAsked: isLinked && kept.asked !== "",
    isAgreed: false,
  };
}

/**
 * What somebody typed, or what a link brought. While a transaction runs, not even another URL can change it. It also
 * says whether they have changed anything themselves.
 */
function useDraft(isBusy: boolean) {
  const [url, save] = useUrlState();
  // The URL has no spaces around the cells, but somebody who types a date needs one for a moment.
  const [own, setOwn] = useState<Draft | null>(null);
  const token = url?.get("token") ?? "";
  const rows = url?.get("rows") ?? "";
  const asked = url?.get("asked") ?? "";
  const draft = useMemo(() => {
    const isSame = own?.kept.token === token && own.kept.rows === rows && own.kept.asked === asked;
    return own && (isBusy || isSame) ? own : readDraft({ token, rows, asked });
  }, [own, isBusy, token, rows, asked]);
  const write = (next: Omit<Draft, "kept">, isUrgent = false, kept = keep(next.token, next.rows, next.wasAsked)) => {
    save({ ...kept }, isUrgent);
    setOwn({ ...next, kept });
  };
  return [draft, write, own !== null] as const;
}

type TypoCheck = (address: string) => boolean;
const noTypos: TypoCheck = () => false;
/**
 * Whether the checksum of an address is wrong. The hash function for that comes after the page, and long before anybody
 * has typed an address. If it doesn't come at all, the last look before the wallet asks still finds a typo.
 */
function useTypoCheck(): TypoCheck {
  const [isMistyped, setMistyped] = useState(() => noTypos);
  useEffect(() => {
    import("./checksum").then(
      (module) => setMistyped(() => module.isMistyped),
      () => {},
    );
  }, []);
  return isMistyped;
}

/** The token at an address that somebody typed. */
function useToken(text: string, isMistyped: TypoCheck) {
  const typed = text.trim();
  const isWhole = isAddress(typed);
  const address = isWhole && !isMistyped(typed) ? typed.toLowerCase() : null;
  const { data, error, refetch } = useQuery({
    queryKey: ["search", address],
    queryFn: ({ signal }) => getJson<Page<TokenRef>>(paths.search(address ?? ""), { signal }),
    enabled: address !== null,
    staleTime: 60_000,
  });
  const [found] = data?.items ?? [];
  const token: LockToken | null = useMemo(
    () => (found && found.decimals !== null ? { ...found, decimals: found.decimals } : null),
    [found],
  );
  let problem: string | null = null;
  if (typed !== "" && !isWhole) problem = "Enter the whole address. It starts with 0x and has 42 characters.";
  else if (isWhole && !address) problem = "This address has a typo. Copy it again.";
  else if (data && !token) problem = "There's no token at this address.";
  // If only a refresh failed, the token is still the same.
  const isMissing = address !== null && !data;
  return {
    token,
    name: found?.name ?? null,
    problem,
    error: isMissing ? error : null,
    refetch,
    isReading: isMissing && !error,
  };
}

function Creation() {
  const config = useConfig();
  const now = useNow();
  const heading = useRef<HTMLHeadingElement>(null);
  const [isBusy, setBusy] = useState(false);
  const [draft, write, hasTyped] = useDraft(isBusy);
  const [created, setCreated] = useState<readonly CreatedLock[]>([]);
  const [isFinished, setFinished] = useState(false);
  const isMistyped = useTypoCheck();
  const { token, name, problem, error, refetch, isReading } = useToken(draft.token, isMistyped);
  // Several transactions can follow one click, and each of them changes the lines.
  const latest = useRef(draft);
  latest.current = draft;

  const { rows, done } = draft;
  const { lines, problems } = useMemo(
    () =>
      checkLines(rows, done + 1, {
        // Without a token the amounts are still open, but everything else can be checked.
        decimals: token?.decimals ?? 36,
        now,
        token: token?.address ?? "",
        contract: site.contracts.locks,
        isMistyped,
      }),
    [rows, done, token, now, isMistyped],
  );
  // A long table takes a moment to draw. Typing goes first.
  const drawn = useDeferredValue(lines);
  const batchSize = config ? batchSizeOf(config, now) : MAX_BATCH;
  // Lines that still need a change are going to be locks too.
  const batches = Math.ceil((lines.length + problems.size) / batchSize);

  useEffect(() => {
    if (!isBusy) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [isBusy]);
  const isShown = useRef(isFinished);
  useEffect(() => {
    if (isShown.current === isFinished) return;
    isShown.current = isFinished;
    window.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, [isFinished]);

  const change = (next: Partial<Draft>) => {
    if (!isBusy) write({ ...draft, ...next });
  };
  const changeNow = useRef(change);
  changeNow.current = change;
  const changeToken = useCallback((token: string) => changeNow.current({ token }), []);
  // Nobody can undo a lock, so a reload or the Back button must never bring back lines that are on their way as if
  // nothing had happened. That's why the URL is right at every moment of a transaction.
  const ask = () => write(latest.current, true, keep(latest.current.token, latest.current.rows, true));
  const settle = (line: number | null) => {
    const { current } = latest;
    if (line === null) return write(current, true);
    write(current, true, keep(current.token, current.rows.slice(line - current.done), false));
  };
  const add = (locks: readonly CreatedLock[], line: number) => {
    const { current } = latest;
    const rest = current.rows.slice(line - current.done);
    setCreated((known) => [...known, ...locks]);
    if (!rest.every(isBlank)) return write({ ...current, rows: rest, done: line, wasAsked: false }, true);
    write({ ...readDraft(NOTHING), token: current.token }, true, NOTHING);
    setFinished(true);
  };

  if (isFinished) {
    return (
      <div className="sheet pt-10 pb-12 sm:pt-18">
        <h1 ref={heading} tabIndex={-1} className="text-42 tracking-[-0.025em] sm:text-64">
          {plural(created.length, "lock exists", "locks exist")} now
        </h1>
        <p className="measure mt-5 text-17 text-muted sm:text-22">
          {created.length === 1
            ? "Nobody can change it, including you."
            : "Nobody can change them, including you. Each one has its own page."}
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          <CopyTextButton text={linksTo(created)}>Copy all links</CopyTextButton>
          <Button
            onClick={() => {
              setCreated([]);
              setFinished(false);
            }}
          >
            Create more locks
          </Button>
        </div>
        <div className="mt-12 sm:mt-14">
          <Section title={created.length === 1 ? "New lock" : "New locks"}>
            <CreatedLocks locks={created} />
          </Section>
        </div>
      </div>
    );
  }

  // Without the form, whatever somebody has filled in would be gone too. So they keep it, and only can't send it.
  const isPaused = config?.newLocksPaused ?? false;
  const isFilledIn = hasTyped || draft.token !== "" || draft.isLinked;
  if (isPaused && !isFilledIn) return <PausedPage />;

  let missing: string | null = null;
  if (draft.token.trim() === "") missing = "Enter the token's address first.";
  else if (!token) missing = isReading ? "Reading the token." : "Check the token's address first.";
  else if (problems.size > 0) missing = `Finish ${linesText([...problems.keys()].map((i) => done + 1 + i))} first.`;
  else if (lines.length === 0) missing = "Add at least one line first.";
  else if (!draft.isAgreed) missing = "Tick the box above first.";

  return (
    <div className="sheet pt-10 pb-12 sm:pt-18">
      <h1 ref={heading} tabIndex={-1} className="text-42 tracking-[-0.025em] sm:text-64">
        Create a lock
      </h1>
      <p className="measure mt-5 text-17 text-muted sm:text-22">
        Lock tokens on a schedule that nobody can change, including you.
      </p>
      {/* It's always here, because a text that comes together with its region isn't read out. */}
      <div role="status">
        {isPaused && (
          <div className="mt-8">
            <PausedNotice />
          </div>
        )}
      </div>
      <fieldset disabled={isBusy} className="mt-12 min-w-0 sm:mt-14 [&:disabled_button]:opacity-50">
        <Section title="Token">
          <TokenField value={draft.token} problem={problem} onChange={changeToken} />
          {/* The line for its name is always there. The table below would jump away from whoever is about to type. */}
          <div aria-live="polite" className="mt-3 min-h-6.5">
            {isReading && <Skeleton />}
            {token && (
              <p>
                <bdi className="font-medium">{token.symbol ?? "Token without a symbol"}</bdi>{" "}
                {name && <bdi className="text-muted">{name}</bdi>}
              </p>
            )}
            {token && <WalletBalance token={token} />}
          </div>
          {error && (
            <div className="mt-3">
              <ErrorState error={error} onRetry={() => void refetch()} />
            </div>
          )}
          <div className="mt-4">
            <Notice>
              Rebasing tokens aren't supported. If the issuer can freeze addresses, take tokens back or limit how much
              may move at once, it can do that to locked tokens too. Then releases can fail.
            </Notice>
          </div>
        </Section>
        <section aria-label="Schedules" className="border-line border-t py-8 sm:py-10">
          <div className="grid grid-cols-1 gap-x-12 gap-y-3 lg:grid-cols-[15rem_minmax(0,1fr)]">
            <h2 className="text-22">Schedules</h2>
            <div className="measure space-y-2 text-15 text-muted">
              <p>
                Each line is one lock. Nothing is free before the cliff, and everything is free at the end. In between,
                a little more vests with every second. A lock without a cliff starts to vest at its start.
              </p>
              <p>
                Dates are in UTC. You can also paste lines from a spreadsheet, load a CSV file with the same columns, or
                plan them in the{" "}
                <Link href="/lab/vesting" className="link">
                  Vesting lab
                </Link>
                .
              </p>
            </div>
          </div>
          {draft.isLinked && (
            <div className="mt-6">
              <Notice>
                {draft.wasAsked
                  ? "Your wallet was already asked to create these locks. Look there first, or they could be created twice."
                  : "These lines came with the link. Check every address and amount before you go on."}
              </Notice>
            </div>
          )}
          {done > 0 && (
            <p className="mt-6 text-15">
              {done === 1 ? "Line 1 is done." : `Lines 1 to ${done} are done.`} These are left.
            </p>
          )}
          <div className="mt-6">
            <ScheduleTable
              rows={rows}
              onChange={(rows) => change({ rows, ...(rows.every(isBlank) && { isLinked: false, wasAsked: false }) })}
              problems={problems}
              who="Beneficiary"
              withTransferable
              firstLine={done + 1}
            />
          </div>
          {batches > 1 && <p className="mt-6">This takes {batches} transactions.</p>}
        </section>
        <Section title="Review">
          {token && drawn.length > 0 ? (
            <Review lines={drawn} token={token} minute={now - (now % 60)} />
          ) : (
            <p className="text-15 text-muted">
              Your schedules are drawn here once the token and at least one line are filled in.
            </p>
          )}
          <div className="mt-8">
            <Notice>Kireal's lock contract is new. Start with an amount you're comfortable testing.</Notice>
          </div>
          <div className="mt-5">
            <Checkbox checked={draft.isAgreed} onChange={(isAgreed) => change({ isAgreed })}>
              I understand that nobody can cancel, change or speed up these locks.
            </Checkbox>
          </div>
        </Section>
      </fieldset>
      <Section title="Create">
        {created.length > 0 && (
          <div className="mb-8">
            <p role="status">
              {plural(created.length, "lock exists", "locks exist")} now. The{" "}
              {lines.length === 1 ? "line above isn't" : "lines above aren't"} locked yet.
            </p>
            <div className="mt-3">
              <CopyTextButton text={linksTo(created)}>Copy all links</CopyTextButton>
            </div>
            <details className="mt-2 text-15">
              <summary className="inline-flex min-h-11 items-center text-streak underline decoration-1 underline-offset-4 hover:decoration-2">
                Show the new locks
              </summary>
              <div className="mt-3">
                <CreatedLocks locks={created} />
              </div>
            </details>
          </div>
        )}
        <CreateLocks
          token={token}
          lines={lines}
          unready={problems.size}
          batchSize={batchSize}
          isPaused={isPaused}
          missing={missing}
          onBusy={(isBusy) => {
            setBusy(isBusy);
            if (isBusy) write(latest.current);
          }}
          onAsk={ask}
          onSettled={settle}
          onCreated={add}
        />
      </Section>
    </div>
  );
}

interface TokenFieldProps {
  readonly value: string;
  readonly problem: string | null;
  readonly onChange: (value: string) => void;
}
/**
 * It's only drawn again if something about it changes. The page itself is drawn twice when its code arrives, and that
 * would delete what somebody has typed or pasted here by then.
 */
const TokenField = memo(function TokenField({ value, problem, onChange }: TokenFieldProps) {
  // Half an address is no mistake while somebody is typing it.
  const [isTyping, setTyping] = useState(false);
  return (
    <Field
      label="Token address"
      mono
      placeholder="0x…"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onFocus={() => setTyping(true)}
      onBlur={() => setTyping(false)}
      error={isTyping && !isAddress(value) ? null : problem}
      className="max-w-[30rem]"
    />
  );
});
