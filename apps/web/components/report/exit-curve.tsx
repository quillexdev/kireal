"use client";

import { Amount } from "@/components/ui/amount";
import { Chart, ChartTable, type Line, type Point } from "@/components/ui/chart";
import { DataTable } from "@/components/ui/table";
import type { Report } from "@/lib/api";
import { amountText, bpsText, formatAmount, formatRatio, share } from "@/lib/format";
import { quoteUnit, type SizeView, sizesOf, tokenUnit } from "@/lib/report";
import { ticksUpTo } from "@/lib/scale";

interface ExitCurveProps {
  readonly report: Report;
  readonly index: number;
  readonly onPick: (index: number) => void;
}

/** How far the name below a line keeps away from it. On a phone, the name takes a fifth of the width. */
function dropOf(points: readonly Point[]): number {
  const [before, end] = points.slice(-2);
  return before && end ? Math.max(0, (end.y - before.y) / (end.x - before.x) / 5) : 0;
}

/** What sales of growing sizes would get, against what the last price says they're worth. */
export function ExitCurve({ report, index, onPick }: ExitCurveProps) {
  const sizes = sizesOf(report);
  const [token, quote] = [tokenUnit(report), quoteUnit(report.quote.asset)];
  const most = sizes.reduce((top, { face, exit }) => [top, face, exit ?? 0n].reduce((a, b) => (a > b ? a : b)), 1n);
  const top = most + most / 6n;
  // On a square-root scale, both a thousandth and the whole can be seen.
  const at = ({ bps }: Pick<SizeView, "bps">) => Math.sqrt(bps / 10_000);
  const quoted = sizes.filter((size): size is SizeView & { exit: bigint } => size.exit !== null);
  const whole = sizes.at(-1) as SizeView;
  const last = quoted.at(-1);
  // The names stand where nothing else is: above the higher line and below the other one, unless that is close to the axis.
  const isAbove = (last?.exit ?? 0n) > whole.face;
  const isLow = share(isAbove ? whole.face : (last?.exit ?? 0n), top) < 0.2;
  // If both lie on the axis, there's only room for one name.
  const isFlat = whole.face === 0n && whole.exit === 0n;
  // The face value is a curve on this scale, so it needs more points than there are sizes.
  const face = Array.from({ length: 41 }, (_, i) => ({ x: i / 40, y: share(whole.face, top) * (i / 40) ** 2 }));
  const points = quoted.map((size) => ({ x: at(size), y: share(size.exit, top) }));
  const lines: Line[] = [
    {
      name: isFlat ? "" : "Face value",
      tone: "ink",
      ...(isAbove && !isLow ? { side: "below", drop: dropOf(face) } : { side: "above" }),
      points: face,
    },
    {
      name: "Exit value",
      tone: "streak",
      ...(isAbove || isLow ? { side: "above" } : { side: "below", drop: dropOf(points) }),
      dots: "all",
      points,
    },
  ];
  return (
    <div>
      <Chart
        label="Exit value by sale size"
        lines={lines}
        xTicks={[100, 1_000, 2_500, 5_000, 10_000].map((bps) => ({ at: at({ bps }), text: bpsText(bps) }))}
        yTicks={ticksUpTo(top).map((tick) => ({ at: share(tick, top), text: amountText(tick, quote) }))}
        rest={index}
        onPick={onPick}
        axis="Sale size as a share of what can be sold, on a square-root scale"
        readings={sizes.map((size) => ({
          x: at(size),
          text:
            size.exit === null ? (
              <>
                No pool would quote a sale of {bpsText(size.bps)}, or <Amount value={size.amount} unit={token} />.
              </>
            ) : (
              <>
                Selling {bpsText(size.bps)}, or <Amount value={size.amount} unit={token} />, would get{" "}
                <Amount value={size.exit} unit={quote} className="font-medium text-streak" />
                {size.face > 0n && `, ${formatRatio(size.exit, size.face)} of its face value`}.
              </>
            ),
        }))}
      />
      <ChartTable>
        <DataTable
          caption="Exit value by sale size"
          rows={sizes}
          keyOf={({ bps }) => bps}
          columns={[
            { title: "Sale size", head: true, render: ({ bps }) => bpsText(bps) },
            { title: "Amount", end: true, render: ({ amount }) => <Amount value={amount} unit={token} /> },
            { title: "Face value", end: true, render: (size) => <Amount value={size.face} unit={quote} /> },
            {
              title: "Exit value",
              end: true,
              render: ({ exit }) => (exit === null ? "Not quoted" : <Amount value={exit} unit={quote} />),
            },
            {
              title: "Exit ratio",
              end: true,
              render: ({ exit, face }) => (exit === null ? "Not quoted" : (formatRatio(exit, face) ?? "No face value")),
            },
            { title: "Sold", end: true, render: ({ sold }) => formatAmount(sold, token.decimals) },
          ]}
        />
      </ChartTable>
    </div>
  );
}
