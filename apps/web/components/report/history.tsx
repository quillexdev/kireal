"use client";

import { useRouter } from "next/navigation";
import { Amount } from "@/components/ui/amount";
import { Chart, ChartTable } from "@/components/ui/chart";
import { Section } from "@/components/ui/section";
import { DataTable } from "@/components/ui/table";
import { type Asset, getJson, type HistoryPoint, paths } from "@/lib/api";
import { dayText, formatRatio, momentText, share } from "@/lib/format";
import { useQuery } from "@/lib/query";
import { quoteUnit } from "@/lib/report";

/** How the exit ratio changed from report to report. Fewer than three points say nothing about that. */
export function History({ address, quote }: { readonly address: string; readonly quote: Asset }) {
  const router = useRouter();
  const { data } = useQuery({
    queryKey: ["history", address, quote],
    queryFn: ({ signal }) => getJson<{ items: readonly HistoryPoint[] }>(paths.history(address, quote), { signal }),
    staleTime: 30_000,
  });
  const points = (data?.items ?? []).flatMap(({ hash, blockTime, face, exitFull }) =>
    exitFull === null || face === "0" ? [] : [{ hash, blockTime, face: BigInt(face), exit: BigInt(exitFull) }],
  );
  const [first, last] = [points[0], points.at(-1)];
  if (!first || !last || points.length < 3) return null;
  const span = Math.max(1, last.blockTime - first.blockTime);
  const x = (time: number) => (time - first.blockTime) / span;
  return (
    <Section title="History" note="How the exit ratio of the whole amount that can be sold has changed.">
      <Chart
        label="Exit ratio over time"
        lines={[
          {
            name: `${formatRatio(last.exit, last.face)}`,
            tone: "streak",
            points: points.map(({ blockTime, exit, face }) => ({ x: x(blockTime), y: share(exit, face) / 1.1 })),
          },
        ]}
        xTicks={[
          { at: 0, text: dayText(first.blockTime) },
          { at: 1, text: dayText(last.blockTime) },
        ]}
        yTicks={[0, 25, 50, 75, 100].map((percent) => ({ at: percent / 110, text: `${percent}%` }))}
        rest={points.length - 1}
        onPick={(index) => router.prefetch(`/r/${points[index]?.hash}`)}
        readings={points.map(({ blockTime, exit, face }) => ({
          x: x(blockTime),
          text: `${momentText(blockTime)}: ${formatRatio(exit, face)} of face value`,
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
              render: ({ hash, blockTime }) => (
                <a href={`/r/${hash}`} className="link">
                  {momentText(blockTime)}
                </a>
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
