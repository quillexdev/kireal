"use client";

import { Amount } from "@/components/ui/amount";
import { type Column, DataTable } from "@/components/ui/table";
import type { Report, Token } from "@/lib/api";
import { errorText } from "@/lib/errors";
import { quoteUnit, tokenUnit } from "@/lib/report";
import { type UnlockRow, unlockRows } from "@/lib/unlocks";
import { useSales, WITHOUT_HOOKED } from "./use-sales";

/** What Kireal's locks release soon, and what the pools of today would pay for it. */
export function Unlocks({ token: { unlocks }, report }: { readonly token: Token; readonly report: Report }) {
  const [token, quote] = [tokenUnit(report), quoteUnit(report.quote.asset)];
  const rows = unlockRows(unlocks);
  const { sales, error } = useSales(
    report,
    rows.map(({ amount }) => amount),
  );
  if (rows.length === 0) {
    return <p className="measure text-15 text-muted">No Kireal locks release this token in the next 90 days.</p>;
  }
  const sold: Column<UnlockRow> = {
    title: "If sold into today's pools",
    end: true,
    render: (_, index) => {
      const sale = sales?.[index];
      if (sale) return <Amount value={sale.out} unit={quote} className="text-streak" />;
      return error === null ? "…" : <span className="text-muted">Not computed</span>;
    },
  };
  const remark =
    report.pools.length === 0
      ? "We can't say what today's pools would pay for these amounts, because only Uniswap's quoter can price them."
      : error !== null
        ? errorText(error)
        : report.hookedPools.length > 0 && WITHOUT_HOOKED;
  return (
    <>
      <DataTable
        caption="Unlocks in the next 90 days"
        rows={rows}
        keyOf={({ name }) => name}
        columns={[
          { title: "Date", head: true, render: ({ name }) => name },
          { title: "Amount", end: true, render: ({ amount }) => <Amount value={amount} unit={token} /> },
          ...(report.pools.length > 0 ? [sold] : []),
        ]}
      />
      {remark && <p className="measure mt-4 text-13 text-muted">{remark}</p>}
    </>
  );
}
