"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Amount } from "@/components/ui/amount";
import { Chart, ChartTable } from "@/components/ui/chart";
import { Section } from "@/components/ui/section";
import { DataTable } from "@/components/ui/table";
import { type Asset, getJson, type HistoryPoint, paths } from "@/lib/api";
import { countText, dayText, formatRatio, momentText, ratioOf } from "@/lib/format";
import { useQuery } from "@/lib/query";
import { quoteUnit, warningsOf } from "@/lib/report";
import { percentAxis } from "@/lib/scale";
import { Warnings } from "./check-tag";

/** With more points than this, their dots would run into each other on a phone. */
const MOST_DOTS = 40;

/** How the exit ratio changed from report to report. Fewer than three points say nothing about that. */
export function History({ address, quote }: { readonly address: string; readonly quote: Asset }) {
  const router = useRouter();
  const { data } = useQuery({
    queryKey: ["history", address, quote],
    queryFn: ({ signal }) => getJson<{ items: readonly HistoryPoint[] }>(paths.history(address, quote), { signal }),
    staleTime: 30_000,
  });
  const points = (data?.items ?? []).flatMap(({ face, exitFull, ...point }) =>
    exitFull === null || face === "0" ? [] : [{ ...point, face: BigInt(face), exit: BigInt(exitFull) }],
  );
  const [first, last] = [points[0], points.at(-1)];
  if (!first || !last || points.length < 3) return null;
  const span = Math.max(1, last.blockTime - first.blockTime);
  const x = (time: number) => (time - first.blockTime) / span;
  const heights = points.map(({ exit, face }) => 100 * ratioOf(exit, face));
  const { end, ticks } = percentAxis(Math.max(...heights));
  return (
    <Section title="History" note="How the exit ratio of the whole amount that can be sold has changed.">
      <Chart
        label="Exit ratio over time"
        lines={[
          {
            name: `${formatRatio(last.exit, last.face)}`,
            tone: "streak",
            dots: points.length > MOST_DOTS ? "shown" : "all",
            points: points.map(({ blockTime }, i) => ({ x: x(blockTime), y: (heights[i] ?? 0) / end })),
          },
        ]}
        xTicks={[
          { at: 0, text: dayText(first.blockTime) },
          { at: 1, text: dayText(last.blockTime) },
        ]}
        yTicks={ticks.map((percent) => ({ at: percent / end, text: `${countText(percent)}%` }))}
        rest={points.length - 1}
        onOpen={(index) => router.push(`/r/${(points[index] ?? last).hash}`)}
        hint="Click or tap a point to open its report. With a keyboard, use the arrow keys and Enter."
        readings={points.map(({ exit, face, ...point }) => ({
          x: x(point.blockTime),
          text: [
            `${momentText(point.blockTime)}: ${formatRatio(exit, face)} of face value`,
            ...warningsOf(point).map(({ title }) => title),
          ].join(". "),
        }))}
      />
      <ChartTable>
        <DataTable
          caption="Exit ratio over time"
          rows={points.toReversed()}
          keyOf={({ hash }) => hash}
          columns={[
            {
              title: "Time",
              head: true,
              render: (point) => (
                <>
                  <span className="inline-flex flex-wrap items-baseline gap-x-3">
                    {/* The list can be long, and hardly anybody opens more than one of its reports. */}
                    <Link href={`/r/${point.hash}`} prefetch={false} className="link inline-block py-3 sm:-my-3">
                      {momentText(point.blockTime)}
                    </Link>{" "}
                    <span className="font-normal text-13 text-muted">Block {countText(Number(point.blockNumber))}</span>
                  </span>
                  <Warnings report={point} />
                </>
              ),
            },
            { title: "Exit value", end: true, render: ({ exit }) => <Amount value={exit} unit={quoteUnit(quote)} /> },
            { title: "Exit ratio", end: true, render: ({ exit, face }) => formatRatio(exit, face) },
          ]}
        />
      </ChartTable>
    </Section>
  );
}
