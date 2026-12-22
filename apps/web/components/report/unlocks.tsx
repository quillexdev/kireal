"use client";

import { Amount } from "@/components/ui/amount";
import { DataTable } from "@/components/ui/table";
import type { Report, Token } from "@/lib/api";
import { dayText } from "@/lib/format";
import { quoteUnit, tokenUnit } from "@/lib/report";
import { useSales } from "./use-sales";

/** What Kireal's locks release soon, and what the pools of today would pay for it. */
export function Unlocks({ token: { unlocks }, report }: { readonly token: Token; readonly report: Report }) {
  const [token, quote] = [tokenUnit(report), quoteUnit(report.quote.asset)];
  const { sales } = useSales(
    report,
    unlocks.map(({ amount }) => BigInt(amount)),
  );
  if (unlocks.length === 0) {
    return <p className="measure text-15 text-muted">No Kireal locks release this token in the next 90 days.</p>;
  }
  return (
    <DataTable
      caption="Unlocks in the next 90 days"
      rows={unlocks}
      keyOf={({ day }) => day}
      columns={[
        { title: "Date", head: true, render: ({ day }) => dayText(day) },
        { title: "Amount", end: true, render: ({ amount }) => <Amount value={amount} unit={token} /> },
        ...(report.pools.length > 0
          ? [
              {
                title: "If sold into today's pools",
                end: true,
                render: (_: unknown, index: number) => {
                  const sale = sales?.[index];
                  return sale ? <Amount value={sale.out} unit={quote} className="text-streak" /> : "…";
                },
              },
            ]
          : []),
      ]}
    />
  );
}
