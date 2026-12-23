import { Amount } from "@/components/ui/amount";
import { Chart, ChartTable, type Line } from "@/components/ui/chart";
import { DataTable } from "@/components/ui/table";
import { ASSETS } from "@/lib/api";
import { afterSelling, type LaunchCurve, priceLabel, priceOf, type Reserves, TOKENS } from "@/lib/curve";
import { formatAmount, share } from "@/lib/format";
import { ticksUpTo } from "@/lib/scale";

interface CurveChartProps {
  readonly curve: LaunchCurve;
  /** Where the trades have brought the curve. */
  readonly now: Reserves;
}

/** The price against the tokens that are sold. The area below the line is the ETH that the curve holds. */
export function CurveChart({ curve, now }: CurveChartProps) {
  const { start, end } = curve;
  const sale = start.y - end.y;
  const sold = start.y - now.y;
  const last = priceOf(end);
  /** The tokens sold in even steps from nothing to everything. */
  const steps = (count: number) => Array.from({ length: count + 1 }, (_, i) => (sale * BigInt(i)) / BigInt(count));
  const placeOf = (tokens: bigint) => ({ tokens, ...afterSelling(curve, tokens) });

  const places = [...new Set([...steps(100), sold])].sort((a, b) => (a < b ? -1 : 1)).map(placeOf);
  // The last price stands at 6/7 of the height. Heights come from the reserves, because tiny prices have few digits.
  const points = places.map(({ tokens, x, y }) => ({
    x: share(tokens, sale),
    y: share(6n * x * end.y, 7n * y * end.x),
  }));
  const lines: Line[] = [{ name: `Last price ${priceLabel(last)}`, tone: "muted", filled: true, points }];
  const index = places.findIndex(({ tokens }) => tokens === sold);
  if (sold > 0n) lines.push({ name: "", tone: "streak", filled: true, points: points.slice(0, index + 1) });
  return (
    <div>
      <Chart
        label="Price by tokens sold"
        lines={lines}
        xTicks={ticksUpTo(sale).map((tick) => ({ at: share(tick, sale), text: formatAmount(tick, TOKENS.decimals) }))}
        yTicks={ticksUpTo(last).map((tick) => ({ at: share(6n * tick, 7n * last), text: priceLabel(tick) }))}
        marks={sold > 0n ? [{ at: share(sold, sale), text: "after these trades" }] : []}
        rest={sold > 0n ? index : places.length - 1}
        axis="Tokens sold. The area below the line is the ETH that the curve holds."
        readings={places.map(({ tokens, ...reserves }) => ({
          x: share(tokens, sale),
          text: (
            <>
              {tokens === 0n ? (
                "Before the first buy"
              ) : (
                <>
                  After <Amount value={tokens} unit={TOKENS} />
                </>
              )}
              : {priceLabel(priceOf(reserves))} each, and <Amount value={reserves.x - start.x} unit={ASSETS.ETH} /> in
              the curve.
            </>
          ),
        }))}
      />
      <ChartTable>
        <DataTable
          caption="Price by tokens sold"
          rows={[...new Set(steps(10))].map(placeOf)}
          keyOf={({ tokens }) => String(tokens)}
          columns={[
            { title: "Tokens sold", head: true, render: ({ tokens }) => <Amount value={tokens} unit={TOKENS} /> },
            { title: "Price", end: true, render: (reserves) => priceLabel(priceOf(reserves)) },
            {
              title: "ETH in the curve",
              end: true,
              render: ({ x }) => <Amount value={x - start.x} unit={ASSETS.ETH} />,
            },
          ]}
        />
      </ChartTable>
    </div>
  );
}
