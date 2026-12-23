import { AddressChip } from "@/components/ui/address";
import { Amount } from "@/components/ui/amount";
import { DataTable } from "@/components/ui/table";
import type { Report } from "@/lib/api";
import { dayText, formatRatio } from "@/lib/format";
import { tokenUnit } from "@/lib/report";

/** What a report leaves out, and why. */
export function Excluded({ report }: { readonly report: Report }) {
  const { excluded, lockedUntil, supply } = report;
  const token = tokenUnit(report);
  const reason = {
    burn: "Burned",
    pool: "In the pools",
    // Most of it can be free long before that day.
    lock: lockedUntil === null ? "Locked" : `Locked, the last of it until ${dayText(lockedUntil)}`,
  };
  if (excluded.length === 0)
    return <p className="measure text-15 text-muted">Every token counts. None is burned, locked or in the pools.</p>;
  return (
    <DataTable
      caption="Tokens that aren't counted"
      rows={excluded}
      keyOf={({ address, reason }) => `${reason}${address}`}
      columns={[
        { title: "Reason", head: true, render: (row) => reason[row.reason] },
        { title: "Held by", render: ({ address }) => <AddressChip value={address} what="holder" /> },
        { title: "Amount", end: true, render: ({ amount }) => <Amount value={amount} unit={token} /> },
        { title: "Share of supply", end: true, render: ({ amount }) => formatRatio(BigInt(amount), BigInt(supply)) },
      ]}
    />
  );
}
