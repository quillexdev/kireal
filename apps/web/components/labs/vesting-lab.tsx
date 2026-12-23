"use client";

import { useDeferredValue, useMemo, useState } from "react";
import { ScheduleTable } from "@/components/locks/schedule-table";
import { useConfig } from "@/components/site/providers";
import { Amount } from "@/components/ui/amount";
import { Button, ButtonLink } from "@/components/ui/button";
import { CopyTextButton } from "@/components/ui/copy";
import { DownloadIcon } from "@/components/ui/icons";
import { later } from "@/components/ui/later";
import { dayText, formatRatio, plural } from "@/lib/format";
import { checkLines, highlightsOf, limited, MAX_ROWS, readPlan, TOKENS, totalOf, withoutFormulas } from "@/lib/plan";
import { EMPTY_ROW, isAddress, isBlank, type Row, type Schedule, writeRows } from "@/lib/schedules";
import { site } from "@/lib/site";
import { hashOf, pack, unpack, useUrlState } from "@/lib/url-state";

/** The lab opens empty, so the pictures and the months can come later. Nothing that stands below them may be in view. */
const VestingPlan = later(
  () => import("./vesting-plan").then((module) => module.VestingPlan),
  <div className="min-h-dvh" />,
);

const LARGE = "max-w-[25em] font-medium text-30 tracking-[-0.015em] sm:text-42";
const SECOND = "mt-4 max-w-[40em] text-17 text-muted sm:min-h-15 sm:text-22";
const NOTHING: readonly Row[] = [EMPTY_ROW];
const isFilled = (row: Row) => !isBlank(row);
/** A date that stays on one line. */
const dateText = (time: number) => dayText(time).replaceAll(" ", "\u00a0");

/** How the lines stand in the URL. */
function packed(rows: readonly Row[]): string {
  const filled = rows.filter(isFilled);
  return filled.length > 0 ? pack(writeRows(filled)) : "";
}
/** The lines of the table, which the URL keeps. */
function useRows(): [readonly Row[], (rows: readonly Row[]) => void] {
  const [values, write] = useUrlState();
  const inUrl = values?.get("rows") ?? "";
  // The URL has no blank lines and no spaces around the cells, but somebody who types needs both for a moment.
  const [own, setOwn] = useState({ inUrl: "", rows: NOTHING });
  const rows = useMemo(() => {
    if (own.inUrl === inUrl) return own.rows;
    const read = readPlan(unpack(inUrl));
    return read.length > 0 ? read : NOTHING;
  }, [own, inUrl]);
  const change = (next: readonly Row[]) => {
    const rows = limited(next);
    const inUrl = packed(rows);
    setOwn({ inUrl, rows });
    write({ rows: inUrl });
  };
  return [rows, change];
}

function saveCsv(rows: readonly Row[]): void {
  const url = URL.createObjectURL(new Blob([writeRows(withoutFormulas(rows))], { type: "text/csv" }));
  const link = Object.assign(document.createElement("a"), { href: url, download: "kireal-vesting.csv" });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Who gets tokens, and when. The answer stands above the table, so that nothing moves while somebody types. */
export function VestingLab() {
  const [rows, change] = useRows();
  const { schedules, problems } = useMemo(() => checkLines(rows), [rows]);
  // A long plan takes a moment to draw. Typing goes first.
  const drawn = useDeferredValue(schedules);
  return (
    <>
      <div className="mt-8 border-line border-t py-8 sm:py-10">
        <div aria-live="polite">
          {schedules.length > 0 ? (
            <Answer schedules={schedules} uncounted={problems.size} />
          ) : (
            <>
              <p className={`${LARGE} text-muted`}>Add a schedule to see when tokens unlock.</p>
              <p className={SECOND}>
                Type a line for each person or group, paste lines from a spreadsheet, or load a CSV file. The plan stays
                in your browser until you share its link.
              </p>
            </>
          )}
        </div>
        <div className="mt-6 flex flex-wrap items-start gap-3 max-sm:empty:hidden sm:min-h-11">
          {schedules.length > 0 && <Actions rows={rows.filter(isFilled)} />}
        </div>
      </div>
      {/* Like on the page for new locks, the table has the whole width. */}
      <section aria-label="Schedules" className="border-line border-t py-8 sm:py-10">
        <div className="mb-6 grid grid-cols-1 gap-x-12 gap-y-3 lg:grid-cols-[15rem_minmax(0,1fr)]">
          <h2 className="text-22">Schedules</h2>
          <p className="measure text-15 text-muted">
            Tokens unlock evenly from the start to the end, and nothing before the cliff. Without a cliff, they unlock
            from the start. Dates are in UTC.
          </p>
        </div>
        <ScheduleTable rows={rows} onChange={change} problems={problems} who="Name" withTransferable={false} />
        {rows.length >= MAX_ROWS && (
          <p className="mt-4 text-15 text-muted">The lab takes up to {MAX_ROWS} lines and leaves out the rest.</p>
        )}
      </section>
      {drawn.length > 0 && <VestingPlan schedules={drawn} />}
    </>
  );
}

function Answer({ schedules, uncounted }: { readonly schedules: readonly Schedule[]; readonly uncounted: number }) {
  const total = totalOf(schedules);
  const { first, last, jump } = highlightsOf(schedules);
  return (
    <>
      <p className={LARGE}>
        All <Amount value={total} unit={TOKENS} className="whitespace-nowrap" /> would be unlocked by {dateText(last)}.
      </p>
      <p className={SECOND}>
        Nothing would unlock before {dateText(first)}.
        {jump && (
          <>
            {" "}
            The largest unlock at once would be{" "}
            <Amount value={jump.amount} unit={TOKENS} className="whitespace-nowrap" /> on {dateText(jump.time)},{" "}
            {formatRatio(jump.amount, total)} of all.
          </>
        )}
        {uncounted > 0 && ` ${plural(uncounted, "line isn't", "lines aren't")} counted yet.`}
      </p>
    </>
  );
}

function Actions({ rows }: { readonly rows: readonly Row[] }) {
  const isClosed = useConfig()?.locksOpen === false;
  // A link may have brought more lines than the lab takes. From here on, only the ones in the table count.
  const hash = hashOf({ rows: packed(rows) });
  return (
    <>
      {isClosed ? (
        <Button reason="Locks aren't live on this network yet.">Turn this into locks</Button>
      ) : (
        <ButtonLink variant="primary" href={`/locks/new#${hash}`}>
          Turn this into locks
        </ButtonLink>
      )}
      <Button onClick={() => saveCsv(rows)}>
        <DownloadIcon />
        Export CSV
      </Button>
      <CopyTextButton text={`${site.url}/lab/vesting#${hash}`}>Copy link</CopyTextButton>
      {!isClosed && rows.some(({ who }) => !isAddress(who)) && (
        <p className="self-center text-15 text-muted">
          Locks go to addresses, not to names. You can enter the addresses on the next page.
        </p>
      )}
    </>
  );
}
