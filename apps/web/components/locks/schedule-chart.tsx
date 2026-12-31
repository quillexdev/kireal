"use client";

import type { ReactNode } from "react";
import { Amount } from "@/components/ui/amount";
import { Chart, ChartTable, type Line, type Reading, type Tick } from "@/components/ui/chart";
import { DataTable } from "@/components/ui/table";
import { amountText, formatRatio, momentText, share, symbolOf, type Unit } from "@/lib/format";
import { ticksUpTo } from "@/lib/scale";
import { bendsOf, datesBetween, monthsBetween, spanOf, type Vesting, vestedAt } from "@/lib/timeline";

export interface ScheduleGroup {
  readonly name: string;
  readonly schedules: readonly Vesting[];
}
interface ScheduleChartProps {
  readonly label: string;
  readonly groups: readonly ScheduleGroup[];
  readonly unit: Unit;
  /** Marks this moment, if it's inside the chart. */
  readonly now?: number;
  /** Which part of the axis to show, if it isn't the time of the schedules. */
  readonly span?: { readonly from: number; readonly to: number };
  /** What to say about a moment, instead of the sum. */
  readonly describe?: (time: number, vested: bigint) => ReactNode;
}
const POINTS = 60;
/** A date with its time is long, and more of them would touch each other on a small tablet. */
const MAX_TICKS = 5;
/** Characters of a symbol that have room in the chart. Whoever makes a token can call it anything. */
const MAX_SYMBOL = 12;
/** More corners than this can't be told apart. */
const MAX_BENDS = 400;
/** Every corner adds up all schedules, and a long table shouldn't make the page wait. */
const MAX_SUMS = 100_000;

function shortUnit(unit: Unit): Unit {
  const letters = [...symbolOf(unit)];
  return letters.length > MAX_SYMBOL ? { ...unit, symbol: `${letters.slice(0, MAX_SYMBOL - 1).join("")}…` } : unit;
}
const vestedOf = (schedules: readonly Vesting[], time: number) =>
  schedules.reduce((sum, schedule) => sum + vestedAt(schedule, time), 0n);

/** Schedules with the same dates as one, for drawing. A long table often has only a few different ones. */
function addUp(schedules: readonly Vesting[]): Vesting[] {
  const sums = new Map<string, Vesting>();
  for (const { amount, start, cliff, end } of schedules) {
    const dates = `${start} ${cliff} ${end}`;
    sums.set(dates, { amount: amount + (sums.get(dates)?.amount ?? 0n), start, cliff, end });
  }
  return [...sums.values()];
}
function cornersOf(stack: readonly Vesting[], from: number, to: number): number[] {
  const bends = bendsOf(stack, from, to);
  const step = Math.ceil(bends.length / Math.min(MAX_BENDS, Math.ceil(MAX_SUMS / stack.length)));
  return bends.filter((_, i) => i % step === 0 || i === bends.length - 1);
}

/** How much is free over time. Several groups stand on top of each other, the first one at the bottom. */
export function ScheduleChart({ label, groups, unit, now, span, describe }: ScheduleChartProps) {
  const all = groups.flatMap(({ schedules }) => schedules);
  if (all.length === 0) return null;
  const { from, to } = span ?? spanOf(all);
  const length = Math.max(1, to - from);
  const total = all.reduce((sum, { amount }) => sum + amount, 0n);
  const x = (time: number) => (time - from) / length;
  // The total stays below the top, where the marks have their names. That's also true for a few units of a token.
  const y = (amount: bigint) => share(8n * amount, 9n * total);

  const below: Vesting[] = [];
  const lines = groups.map(({ name, schedules }): Line => {
    below.push(...schedules);
    const stack = addUp(below);
    const size = share(
      schedules.reduce((sum, { amount }) => sum + amount, 0n),
      total,
    );
    return {
      // A thin layer has no room for its name. The table has all of them.
      name: groups.length > 1 && size > 0.08 ? name : "",
      tone: "muted",
      filled: true,
      side: "below",
      points: cornersOf(stack, from, to).map((time) => ({ x: x(time), y: y(vestedOf(stack, time)) })),
    };
  });

  const isNowInside = now !== undefined && now >= from && now <= to;
  const moments = new Set(Array.from({ length: POINTS + 1 }, (_, i) => Math.round(from + (length * i) / POINTS)));
  if (isNowInside) moments.add(now);
  const times = [...moments].sort((a, b) => a - b);
  const readings = times.map((time): Reading => {
    const free = vestedOf(all, time);
    const text =
      describe?.(time, free) ?? `${momentText(time)}: ${amountText(free, unit)} vested of ${amountText(total, unit)}`;
    return { x: x(time), text };
  });
  const marks: Tick[] = isNowInside ? [{ at: x(now), text: "now" }] : [];
  return (
    <Chart
      label={label}
      // The highest line first, so that every lower layer is drawn over it.
      lines={lines.toReversed()}
      xTicks={datesBetween(from, to, MAX_TICKS).map(({ time, text }, i) => ({ at: x(time), text, minor: i % 2 === 1 }))}
      yTicks={ticksUpTo(total, 3).map((tick) => ({ at: y(tick), text: amountText(tick, shortUnit(unit)) }))}
      readings={readings}
      rest={isNowInside ? times.indexOf(now) : times.length - 1}
      marks={marks}
    />
  );
}

/** More dates than this would make the table longer than anybody reads. The months between them are enough. */
const MAX_DATES = 24;

interface VestingTableProps {
  readonly caption: string;
  readonly schedules: readonly Vesting[];
  readonly unit: Unit;
}
/** The same as the chart in numbers: at the dates of the schedules, and at the beginning of every month. */
export function VestingTable({ caption, schedules, unit }: VestingTableProps) {
  const stack = addUp(schedules);
  const { from, to } = spanOf(stack);
  const total = vestedOf(stack, to);
  const dates = new Set(stack.flatMap(({ start, cliff, end }) => [start, cliff, end]));
  const months = monthsBetween(from, to).filter((month) => month < to);
  const moments = [...new Set([from, ...(dates.size > MAX_DATES ? [] : dates), ...months, to])].sort((a, b) => a - b);
  return (
    <ChartTable>
      <DataTable
        caption={caption}
        rows={moments.map((time) => ({ time, vested: vestedOf(stack, time) }))}
        keyOf={({ time }) => time}
        columns={[
          { title: "Time", head: true, render: ({ time }) => momentText(time) },
          { title: "Vested", end: true, render: ({ vested }) => <Amount value={vested} unit={unit} /> },
          { title: "Share", end: true, render: ({ vested }) => formatRatio(vested, total) },
        ]}
      />
    </ChartTable>
  );
}
