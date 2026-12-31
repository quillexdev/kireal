"use client";

import Link from "next/link";
import { notFound, useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { AddressChip } from "@/components/ui/address";
import { Amount } from "@/components/ui/amount";
import { later } from "@/components/ui/later";
import { Facts, Section } from "@/components/ui/section";
import { ErrorState, Notice, Skeleton } from "@/components/ui/states";
import { DataTable } from "@/components/ui/table";
import { getJson, type LockDetail, paths, type TokenRef } from "@/lib/api";
import type { LockHoldings } from "@/lib/chain";
import { ApiError } from "@/lib/errors";
import { countText, formatExact, formatRatio, momentText, symbolOf, type Unit } from "@/lib/format";
import {
  amountsAt,
  canPay,
  eventCountText,
  isNobody,
  isReleasing,
  isShort,
  type LockEvent,
  missingIn,
  unitOf,
  unlike,
  vestingOf,
  withEvents,
} from "@/lib/locks";
import { useQuery } from "@/lib/query";
import { site } from "@/lib/site";
import { vestedAt } from "@/lib/timeline";
import { ScheduleChart, VestingTable } from "./schedule-chart";
import { WhenOpen } from "./when-open";

const LockActions = later(() => import("./lock-actions").then((module) => module.LockActions));

interface LockPageProps {
  readonly id: string;
  readonly initial: LockDetail | null;
  /** It's in the contract, but the index hasn't read it yet. */
  readonly isNew: boolean;
}

export const LockPage = (props: LockPageProps) => (
  <WhenOpen>
    <OneLock {...props} />
  </WhenOpen>
);

function OneLock({ id, initial, isNew }: LockPageProps) {
  const router = useRouter();
  // What this visitor has just done. The index needs a few seconds until it knows that too.
  const [recent, setRecent] = useState<readonly LockEvent[]>([]);
  // Something failed, so somebody else may have changed the lock. The index will know it by this time.
  const [doubtUntil, setDoubtUntil] = useState(0);
  const { data, error, refetch } = useQuery({
    queryKey: ["lock", id],
    queryFn: ({ signal }) => getJson<LockDetail>(paths.lock(id), { signal }),
    ...(initial && { initialData: initial, initialDataUpdatedAt: 0 }),
    refetchInterval: ({ state: { data } }) => {
      const isBehind = data ? missingIn(data, recent).length > 0 : isNew;
      return isBehind || Date.now() < doubtUntil ? 2_000 : 30_000;
    },
  });
  // Only now can the server give the page its title. It keeps its older answer for up to five seconds.
  const isIndexed = isNew && data !== undefined;
  useEffect(() => {
    if (!isIndexed) return;
    const timer = setTimeout(() => router.refresh(), 5_000);
    return () => clearTimeout(timer);
  }, [isIndexed, router]);

  if (data) {
    return (
      <LockSheet
        lock={withEvents(data, recent)}
        recent={recent}
        onEvents={(events) => setRecent((known) => [...known, ...events])}
        onTrouble={() => setDoubtUntil(Date.now() + 10_000)}
      />
    );
  }
  const isUnknown = error instanceof ApiError && error.code === "LOCK_NOT_FOUND";
  if (isUnknown && !isNew) notFound();
  return (
    <div className="sheet pt-8 pb-24 sm:pt-12">
      <h1 className="text-22">Lock {id}</h1>
      <div className="mt-8 sm:mt-10">
        {error && !isUnknown ? (
          <ErrorState error={error} onRetry={() => void refetch()} />
        ) : (
          <div className="max-w-[60rem]">
            <Skeleton className="h-9 w-4/5 sm:h-12" />
            <p role="status" className="mt-6 text-muted">
              {isNew && "This lock is new. Everything about it will be here in a few seconds."}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

/** The chain's time. It goes on by itself between two answers, and never back, because nothing vests backwards. */
function useChainTime(asOf: number): number {
  const [time, setTime] = useState(asOf);
  useEffect(() => {
    const arrived = Date.now();
    const timer = setInterval(() => {
      const passed = Math.floor((Date.now() - arrived) / 1_000);
      setTime((last) => Math.max(last, asOf + passed));
    }, 1_000);
    return () => clearInterval(timer);
  }, [asOf]);
  return Math.max(time, asOf);
}

/**
 * What the lock contract has of a token, and what it owes. It's asked once, and again after what this visitor does. The
 * API can't know it, so without an answer from the chain the page says nothing about it.
 */
const useHoldings = ({ address }: TokenRef) =>
  useQuery({
    queryKey: ["holdings-of-locks", address],
    queryFn: async () => {
      const { createRpc, lockHoldings } = await import("@/lib/chain");
      return lockHoldings(createRpc([site.rpcUrl]), site.contracts.locks, address);
    },
  });

interface LockSheetProps {
  readonly lock: LockDetail;
  readonly recent: readonly LockEvent[];
  readonly onEvents: (events: readonly LockEvent[]) => void;
  readonly onTrouble: () => void;
}

function LockSheet({ lock, recent, onEvents, onTrouble }: LockSheetProps) {
  const { id, token } = lock;
  const time = useChainTime(lock.asOf);
  const canRelease = isReleasing(lock, time);
  const { data: holdings, refetch: askAgain } = useHoldings(token);
  const heading = useRef<HTMLHeadingElement>(null);
  // Some buttons are gone after their transaction, and the focus would be lost with them.
  useEffect(() => {
    if (recent.length > 0 && document.activeElement === document.body) heading.current?.focus({ preventScroll: true });
  }, [recent]);
  return (
    <div className="sheet pt-8 pb-12 sm:pt-12">
      <h1 ref={heading} tabIndex={-1} className="flex flex-wrap items-baseline gap-x-3 text-22">
        Lock {id}{" "}
        <span className="font-normal text-muted">
          <bdi>{token.symbol ?? "Token without a symbol"}</bdi> {token.name && <bdi>{token.name}</bdi>}
        </span>
      </h1>
      <p className="text-15 text-muted">
        <AddressChip value={token.address} what="token address" place="token" />
      </p>
      {/* It's always here, because a text that comes together with its region isn't read out. */}
      <div role="status">
        {holdings && isShort(holdings) && (
          <div className="mt-6">
            <TokensGone holdings={holdings} unit={unitOf(token)} />
          </div>
        )}
      </div>
      <div className="mt-8 sm:mt-10">
        <Answer lock={lock} time={time} />
      </div>
      {canRelease && <Ready lock={lock} time={time} holdings={holdings} />}
      {/* The buttons need a wallet and come later than the rest, so their place is kept free. */}
      <div className={canRelease ? "mt-4 min-h-11" : ""}>
        <LockActions
          lock={lock}
          time={time}
          onEvents={(events) => {
            onEvents(events);
            void askAgain();
          }}
          onTrouble={() => {
            onTrouble();
            void askAgain();
          }}
        />
      </div>
      <div className="mt-12 sm:mt-14">
        <Section title="Schedule" note="Nobody can cancel, change or speed up this lock, including whoever made it.">
          <Schedule lock={lock} time={time} />
        </Section>
        <Section title="About this lock">
          <About lock={lock} />
        </Section>
        <Section title="History">
          <History lock={lock} />
        </Section>
      </div>
    </div>
  );
}

interface AtTime {
  readonly lock: LockDetail;
  readonly time: number;
}

/** What a lock comes down to at this moment. */
function Answer({ lock, time }: AtTime) {
  const unit = unitOf(lock.token);
  const { total, vested, released, ready } = amountsAt(lock, time);
  const all = <Amount value={total} unit={unit} />;
  const large = "max-w-[25em] font-medium text-30 tracking-[-0.015em] sm:text-42";
  const small = "mt-4 max-w-[40em] text-17 text-muted sm:text-22";
  const end = momentText(lock.end);
  if (time >= lock.end) {
    return (
      <div>
        <p className={large}>All {all} have vested.</p>
        <p className={small}>
          {ready === 0n && "Everything was released to the beneficiary."}
          {ready > 0n && released === 0n && "Nothing was released yet."}
          {ready > 0n && released > 0n && (
            <>
              <Amount value={released} unit={unit} bare /> of them were released so far.
            </>
          )}
        </p>
      </div>
    );
  }
  if (vested > 0n) {
    return (
      <div>
        <p className={large}>
          <Amount value={vested} unit={unit} bare /> of {all} have vested.
        </p>
        <p className={small}>
          That's <strong className="font-medium text-ink">{formatRatio(vested, total)}</strong>. The rest vests bit by
          bit until {end}.
        </p>
      </div>
    );
  }
  const first = vestedAt(vestingOf(lock), lock.cliff);
  return (
    <div>
      <p className={large}>None of the {all} have vested yet.</p>
      <p className={small}>
        {first === total && <>They vest all at once on {end}.</>}
        {first === 0n && (
          <>
            They vest bit by bit from {momentText(lock.cliff)} until {end}.
          </>
        )}
        {first > 0n && first < total && (
          <>
            <Amount value={first} unit={unit} /> vest on {momentText(lock.cliff)}, and the rest bit by bit until {end}.
          </>
        )}
      </p>
    </div>
  );
}

/** The contract's books say what every lock should still have. A token can take it away without telling them. */
function TokensGone({ holdings: { owed, held }, unit }: { readonly holdings: LockHoldings; readonly unit: Unit }) {
  const [needed, left] = unlike(owed, held, unit.decimals);
  const symbol = symbolOf(unit);
  const amount = (value: bigint, digits: string) => (
    <span title={`${formatExact(value, unit.decimals)} ${symbol}`}>
      {digits} <bdi>{symbol}</bdi>
    </span>
  );
  return (
    <Notice>
      <p className="font-medium">{held === 0n ? "The locked tokens are gone." : "Some locked tokens are gone."}</p>
      <p className="mt-1">
        The lock contract should still hold {amount(owed, needed)} for all locks of this token together, but it{" "}
        {held === 0n ? (
          "has none, so no release can work now."
        ) : (
          <>only has {amount(held, left)}, so not every release can work.</>
        )}{" "}
        This can happen if a token's issuer is able to take tokens back or to change balances.
      </p>
    </Notice>
  );
}

/** What can be released at this moment, and by whom. As long as nobody knows what the contract has, it counts as enough. */
function Ready({ lock, time, holdings }: AtTime & { readonly holdings: LockHoldings | undefined }) {
  const { ready } = amountsAt(lock, time);
  const isThere = !holdings || canPay(holdings, ready);
  return (
    <div className="mt-8">
      <p>
        <Amount value={ready} unit={unitOf(lock.token)} className="font-medium" />{" "}
        {isThere ? "can be released now." : "are due, but the lock contract doesn't have that many."}
      </p>
      <p className="measure text-15 text-muted">
        {isThere ? "Anyone can send this." : "A release can't work until it does."} The tokens go to{" "}
        <AddressChip value={lock.beneficiary} what="beneficiary" copy={false} />.
      </p>
    </div>
  );
}

/** The space is there for whoever hears or copies it. A margin alone would leave one long word. */
const Hint = ({ children }: { readonly children: ReactNode }) => (
  <>
    {" "}
    <span className="ml-2 text-muted">{children}</span>
  </>
);

function Schedule({ lock, time }: AtTime) {
  const { start, cliff, end } = lock;
  const unit = unitOf(lock.token);
  const vesting = vestingOf(lock);
  const { total, vested, released, locked } = amountsAt(lock, time);
  // The text above the chart names a minute, so it says what was true when that minute began.
  const minute = time - (time % 60);
  // "Now" is in the picture as long as the schedule keeps at least half of it.
  const length = end - start;
  const span = {
    from: minute < start && start - minute <= length ? minute : start,
    to: minute > end && minute - end <= length ? minute : end,
  };
  return (
    <>
      <ScheduleChart
        label="How much vests over time"
        groups={[{ name: "Vested", schedules: [vesting] }]}
        unit={unit}
        now={minute}
        span={span}
      />
      <VestingTable caption="How much vests over time" schedules={[vesting]} unit={unit} />
      <div className="mt-6">
        <Facts
          items={[
            [
              "Vested",
              <>
                <Amount value={vested} unit={unit} />
                <Hint>{formatRatio(vested, total)}, freed by the schedule</Hint>
              </>,
            ],
            [
              "Released",
              <>
                <Amount value={released} unit={unit} />
                <Hint>sent to the beneficiary</Hint>
              </>,
            ],
            [
              "Still locked",
              <>
                <Amount value={locked} unit={unit} />
                <Hint>not vested yet</Hint>
              </>,
            ],
            ["Start", momentText(start)],
            ["Cliff", cliff > start ? momentText(cliff) : "None"],
            ["End", momentText(end)],
          ]}
        />
      </div>
    </>
  );
}

function About({ lock }: { readonly lock: LockDetail }) {
  const { token, beneficiary, creator, pendingBeneficiary, transferable } = lock;
  return (
    <Facts
      items={[
        ["Beneficiary", <AddressChip key="to" value={beneficiary} what="beneficiary" full />],
        pendingBeneficiary && [
          "Offered to",
          <AddressChip key="offer" value={pendingBeneficiary} what="new address" full />,
        ],
        ["Created by", <AddressChip key="by" value={creator} what="creator" full />],
        ["Created", momentText(lock.createdAt)],
        ["Transferable", transferable ? "Yes, the beneficiary can offer it to another address" : "No"],
        [
          "Token",
          <Link key="token" href={`/t/${token.address}`} className="link -my-3 inline-flex min-h-11 items-center">
            See what it can be sold for
          </Link>,
        ],
      ]}
    />
  );
}

/** What happened. The address stands behind it. */
const EVENTS = {
  created: "Created for",
  released: "Released to",
  offered: "Offered to",
  transferred: "Accepted by",
};
/** A narrow table puts the hour below the day, and leaves both of them whole. */
const firmMoment = (at: number) => momentText(at).replace(/([^,]) /g, "$1\u00a0");

function History({ lock }: { readonly lock: LockDetail }) {
  const { events, eventCount } = lock;
  const unit = unitOf(lock.token);
  return (
    <>
      <DataTable
        caption="History of this lock"
        rows={events}
        keyOf={(_, index) => eventCount - index}
        columns={[
          {
            title: "Event",
            head: true,
            render: ({ kind, account }) =>
              kind === "offered" && isNobody(account) ? (
                "Offer taken back"
              ) : (
                <>
                  <span className="whitespace-nowrap">{EVENTS[kind]}</span>{" "}
                  <span className="whitespace-nowrap font-normal">
                    <AddressChip value={account} copy={false} />
                  </span>
                </>
              ),
          },
          { title: "Amount", end: true, render: ({ amount }) => amount && <Amount value={amount} unit={unit} /> },
          { title: "Time", end: true, render: ({ at }) => firmMoment(at) },
          {
            title: "Transaction",
            end: true,
            render: ({ tx }) => <AddressChip value={tx} what="transaction" place="tx" />,
          },
        ]}
      />
      {eventCount > events.length && (
        <p className="mt-4 text-15 text-muted">
          These are the newest {countText(events.length)} of {eventCountText(eventCount)} events.
        </p>
      )}
    </>
  );
}
