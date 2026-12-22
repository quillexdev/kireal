"use client";

import type { ReactNode } from "react";
import { Chart, type Line, type Reading, type Tick } from "@/components/ui/chart";
import { amountText, momentText, share, type Unit } from "@/lib/format";
import { ticksUpTo } from "@/lib/scale";
import { bendsOf, datesBetween, spanOf, type Vesting, vestedAt } from "@/lib/timeline";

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

const vestedOf = (schedules: readonly Vesting[], time: number) =>
  schedules.reduce((sum, schedule) => sum + vestedAt(schedule, time), 0n);

/** How much is free over time. Several groups stand on top of each other, the first one at the bottom. */
export function ScheduleChart({ label, groups, unit, now, span, describe }: ScheduleChartProps) {
  const all = groups.flatMap(({ schedules }) => schedules);
  if (all.length === 0) return null;
  const { from, to } = span ?? spanOf(all);
  const length = Math.max(1, to - from);
  const total = all.reduce((sum, { amount }) => sum + amount, 0n);
  const top = total + total / 8n;
  const x = (time: number) => (time - from) / length;

  const below: Vesting[] = [];
  const lines = groups.map(({ name, schedules }): Line => {
    below.push(...schedules);
    const stack = [...below];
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
      points: bendsOf(stack, from, to).map((time) => ({ x: x(time), y: share(vestedOf(stack, time), top) })),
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
      xTicks={datesBetween(from, to).map(({ time, text }) => ({ at: x(time), text }))}
      yTicks={ticksUpTo(total, 3).map((tick) => ({ at: share(tick, top), text: amountText(tick, unit) }))}
      readings={readings}
      rest={isNowInside ? times.indexOf(now) : times.length - 1}
      marks={marks}
    />
  );
}
