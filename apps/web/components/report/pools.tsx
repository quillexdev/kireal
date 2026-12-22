import { AddressChip } from "@/components/ui/address";
import { Amount } from "@/components/ui/amount";
import { CopyButton } from "@/components/ui/copy";
import { Notice } from "@/components/ui/states";
import { DataTable } from "@/components/ui/table";
import type { Report } from "@/lib/api";
import { bpsText, countText, feeText, formatRatio, plural, priceText, shortHex } from "@/lib/format";
import { quoteUnit, tokenUnit } from "@/lib/report";
import { LegTag } from "./check-tag";

/** The ID of a v4 pool has no page of its own in the explorer. */
const PoolName = ({ kind, id }: { readonly kind: "v3" | "v4"; readonly id: string }) => (
  <span className="inline-flex flex-wrap items-baseline gap-x-2">
    {kind}
    {kind === "v3" ? (
      <AddressChip value={id} what="pool" />
    ) : (
      <span className="inline-flex items-center">
        <span className="font-mono text-[0.92em]" title={id}>
          {shortHex(id)}
        </span>
        <CopyButton text={id} what="pool ID" />
      </span>
    )}
  </span>
);

const SKIPPED: Record<Report["skippedPools"][number]["reason"], string> = {
  TOO_MANY_TICKS: "Has too many price steps to read",
  BEYOND_LIMIT: "A report uses at most 8 pools of each kind",
  NO_LIQUIDITY: "Has nothing to pay with",
  REFUSED: "Its hook refused every sale we tried",
  FULL_FEE: "Keeps the whole sale as its fee",
  EDGE_PRICE: "Its price is at the end of Uniswap's range",
};

/** Every pool of a report, and what it takes of the chosen size. */
export function Pools({ report, index }: { readonly report: Report; readonly index: number }) {
  const { pools, hookedPools, sizes, skippedPools, skippedCount, v2, v4IndexPercent } = report;
  const size = sizes[index];
  const [token, quote] = [tokenUnit(report), quoteUnit(report.quote.asset)];
  if (!size) return null;
  const legOf = (pool: number) => size.engine.legs.find((leg) => leg.pool === pool);
  const quoteOf = (pool: number) => size.quotes.find((one) => one.pool === pool)?.out;
  const at = bpsText(size.bps);
  return (
    <div className="flex flex-col gap-10">
      {v4IndexPercent < 100 && (
        <Notice>Still indexing Uniswap v4 pools ({v4IndexPercent}%). Some pools may be missing.</Notice>
      )}
      {pools.length > 0 && (
        <DataTable
          caption={`Pools, and what each one takes of a sale of ${at}`}
          rows={pools}
          keyOf={({ id }) => id}
          columns={[
            { title: "Pool", head: true, render: ({ kind, id }) => <PoolName kind={kind} id={id} /> },
            { title: "Fee", end: true, render: ({ feePips }) => feeText(feePips) },
            { title: "Price", end: true, render: ({ spotPrice }) => `${priceText(spotPrice)} ${quote.symbol}` },
            {
              title: `Takes of a ${at} sale`,
              end: true,
              render: ({ index: pool }) => formatRatio(BigInt(legOf(pool)?.sold ?? 0), BigInt(size.amount)) ?? "0%",
            },
            {
              title: "Pays",
              end: true,
              render: ({ index: pool }) => <Amount value={legOf(pool)?.out ?? "0"} unit={quote} />,
            },
            {
              title: "Chain check",
              render: ({ index: pool }) => {
                const leg = legOf(pool);
                return leg ? <LegTag check={leg.check} /> : <span className="text-muted">Not used at this size</span>;
              },
            },
          ]}
        />
      )}
      {hookedPools.length > 0 && (
        <div>
          <p className="measure mb-4 text-15 text-muted">
            These pools use a hook that can change or refuse a swap. Their numbers come from Uniswap's quoter, not from
            Kireal's engine, and only count if a trial sale at the same block is paid in full.
          </p>
          <DataTable
            caption={`Pools with a hook, and what the quoter says about a sale of ${at}`}
            rows={hookedPools}
            keyOf={({ id }) => id}
            columns={[
              { title: "Pool", head: true, render: ({ id }) => <PoolName kind="v4" id={id} /> },
              { title: "Hook", render: ({ hook }) => <AddressChip value={hook} what="hook" /> },
              { title: "Best price", end: true, render: ({ spotPrice }) => `${priceText(spotPrice)} ${quote.symbol}` },
              {
                title: `Quote for ${at}`,
                end: true,
                render: ({ index: pool }) => {
                  const out = quoteOf(pool);
                  return out === undefined ? (
                    <span className="text-muted">Not quoted</span>
                  ) : (
                    <Amount value={out} unit={quote} />
                  );
                },
              },
            ]}
          />
        </div>
      )}
      {skippedCount > 0 && (
        <details className="text-15">
          <summary className="inline-flex min-h-11 items-center text-streak underline decoration-1 underline-offset-4 hover:decoration-2">
            {plural(skippedCount, "more pool")} {skippedCount === 1 ? "isn't" : "aren't"} part of this report
          </summary>
          <div className="mt-3">
            <DataTable
              caption="Pools that aren't part of this report"
              rows={skippedPools}
              keyOf={({ id }) => id}
              columns={[
                {
                  title: "Pool",
                  head: true,
                  render: ({ id }) => <PoolName kind={id.length === 42 ? "v3" : "v4"} id={id} />,
                },
                { title: "Reason", render: ({ reason }) => SKIPPED[reason] },
              ]}
            />
            {skippedCount > skippedPools.length && (
              <p className="mt-3 text-muted">
                These are {countText(skippedPools.length)} of {countText(skippedCount)}.
              </p>
            )}
          </div>
        </details>
      )}
      {v2 && (
        <p className="measure text-15 text-muted">
          This token also has a Uniswap v2 pair, <AddressChip value={v2.pair} what="v2 pair" />, which holds{" "}
          <Amount value={v2.reserve} unit={quote} />. Reports cover v3 and v4 pools only.
        </p>
      )}
      <p className="sr-only">Amounts of {token.symbol ?? "the token"} are for the chosen sale size.</p>
    </div>
  );
}
