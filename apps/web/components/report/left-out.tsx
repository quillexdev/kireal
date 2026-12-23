import { DataTable } from "@/components/ui/table";
import type { Report } from "@/lib/api";
import { countText } from "@/lib/format";
import { PoolName } from "./pool-name";

const REASONS: Record<Report["skippedPools"][number]["reason"], string> = {
  TOO_MANY_TICKS: "Has too many price steps to read",
  BEYOND_LIMIT: "A report uses at most 8 pools of each kind",
  NO_LIQUIDITY: "Has nothing to pay with",
  REFUSED: "Its hook refused every sale we tried",
  FULL_FEE: "Keeps the whole sale as its fee",
  EDGE_PRICE: "Its price is at the end of Uniswap's range",
};

/** The pools that a report doesn't use, and why. */
export const LeftOut = ({ report: { skippedPools, skippedCount } }: { readonly report: Report }) => (
  <>
    <DataTable
      caption="Pools that aren't part of this report"
      rows={skippedPools}
      keyOf={({ id }) => id}
      columns={[
        { title: "Pool", head: true, render: ({ id }) => <PoolName kind={id.length === 42 ? "v3" : "v4"} id={id} /> },
        { title: "Reason", render: ({ reason }) => REASONS[reason] },
      ]}
    />
    {skippedCount > skippedPools.length && (
      <p className="mt-3 text-muted">
        These are {countText(skippedPools.length)} of {countText(skippedCount)}.
      </p>
    )}
  </>
);
