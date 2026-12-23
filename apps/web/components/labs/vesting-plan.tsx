"use client";

import { memo, useMemo, useState } from "react";
import { ScheduleChart } from "@/components/locks/schedule-chart";
import { Amount } from "@/components/ui/amount";
import { Button } from "@/components/ui/button";
import { Section } from "@/components/ui/section";
import { type Column, DataTable } from "@/components/ui/table";
import { useNow } from "@/components/ui/time";
import { amountText, countText, dayText, formatAmount, formatRatio, momentText, monthText } from "@/lib/format";
import { type Group, groupsOf, type Month, monthsOf, TOKENS, titlesOf, totalOf } from "@/lib/plan";
import type { Schedule } from "@/lib/schedules";
import { spanOf } from "@/lib/timeline";

const TITLES = { month: "Month", sum: "Unlocks", all: "All", soFar: "Unlocked so far", share: "Share" };
/** Months in the table, before somebody asks for more. */
const FIRST = 12;
const MINUTE = 60;
const LONG_SPAN = 60 * 86_400;
/** Several long names can be wider than the page. They scroll in their own place, with the keyboard too. */
const SCROLLS = { role: "region", "aria-label": "Unlocks by month and name", tabIndex: 0 };

/** What the schedules come to over time, as a picture and month by month. */
export const VestingPlan = memo(function VestingPlan({ schedules }: { readonly schedules: readonly Schedule[] }) {
  const groups = useMemo(() => {
    const found = groupsOf(schedules);
    const names = titlesOf(found, Object.values(TITLES));
    return found.map(({ schedules }, index): Group => ({ name: names[index] ?? "", schedules }));
  }, [schedules]);
  return (
    <>
      <Section
        title="Unlocked over time"
        note={groups.length > 1 && "Each layer is a name, and the highest line is all of them together."}
      >
        <Layers schedules={schedules} groups={groups} />
      </Section>
      <Section title="Month by month" note="How many tokens unlock in each month, from the first unlock on.">
        <Months groups={groups} />
      </Section>
    </>
  );
});

/** Only this part listens to the clock, and it's only drawn again when a minute is over. */
function Layers({ schedules, groups }: { readonly schedules: readonly Schedule[]; readonly groups: readonly Group[] }) {
  const now = Math.floor(useNow() / MINUTE) * MINUTE;
  return useMemo(() => {
    const total = totalOf(schedules);
    const { from, to } = spanOf(schedules);
    const when = to - from > LONG_SPAN ? dayText : momentText;
    return (
      <ScheduleChart
        label="Unlocked tokens over time"
        groups={groups}
        unit={TOKENS}
        now={now}
        describe={(time, free) =>
          `${when(time)}: ${formatAmount(free, TOKENS.decimals)} of ${amountText(total, TOKENS)} unlocked, ${formatRatio(free, total)}`
        }
      />
    );
  }, [schedules, groups, now]);
}

function Months({ groups }: { readonly groups: readonly Group[] }) {
  const [isLong, setLong] = useState(false);
  const [wantsNames, setWantsNames] = useState(false);
  const canSplit = groups.length > 1;
  const isSplit = canSplit && wantsNames;
  const { months, count } = useMemo(
    () => monthsOf(groups, isLong ? Number.POSITIVE_INFINITY : FIRST),
    [groups, isLong],
  );
  const total = totalOf(groups.flatMap(({ schedules }) => schedules));
  const amount = (value: bigint) => (
    <Amount value={value} unit={TOKENS} bare className={value === 0n ? "text-muted" : ""} />
  );
  const names = groups.map(
    ({ name }, index): Column<Month> => ({
      title: name,
      end: true,
      render: ({ amounts }) => amount(amounts[index] ?? 0n),
    }),
  );
  const share: Column<Month> = { title: TITLES.share, end: true, render: ({ soFar }) => formatRatio(soFar, total) };
  const columns: Column<Month>[] = [
    { title: TITLES.month, head: true, render: ({ end }) => monthText(end - 1).replace(" ", "\u00a0") },
    ...(isSplit ? names : []),
    { title: isSplit ? TITLES.all : TITLES.sum, end: true, render: ({ all }) => amount(all) },
    { title: TITLES.soFar, end: true, render: ({ soFar }) => amount(soFar) },
    // The names need its room.
    ...(isSplit ? [] : [share]),
  ];
  return (
    <>
      <div {...(isSplit ? SCROLLS : {})} className="overflow-x-auto">
        <DataTable
          caption="Tokens that unlock in each month"
          rows={months}
          keyOf={({ end }) => end}
          columns={columns}
        />
      </div>
      <div className="mt-4 flex flex-wrap gap-3">
        {count > FIRST && (
          <Button onClick={() => setLong(!isLong)}>
            {isLong ? `Show the first ${FIRST} months` : `Show all ${countText(count)} months`}
          </Button>
        )}
        {canSplit && (
          <Button onClick={() => setWantsNames(!isSplit)}>{isSplit ? "Show only the sum" : "Split by name"}</Button>
        )}
      </div>
    </>
  );
}
