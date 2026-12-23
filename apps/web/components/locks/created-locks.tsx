import Link from "next/link";
import { Amount } from "@/components/ui/amount";
import { DataTable } from "@/components/ui/table";
import { momentText, shortHex, type Unit } from "@/lib/format";
import type { Schedule } from "@/lib/schedules";
import { site } from "@/lib/site";

/** A lock that somebody has just made. The index may not know it yet. */
export interface CreatedLock {
  readonly id: string;
  readonly unit: Unit;
  readonly schedule: Schedule;
}

/** One link per line. */
export const linksTo = (locks: readonly CreatedLock[]) => locks.map(({ id }) => `${site.url}/locks/${id}`).join("\n");

export const CreatedLocks = ({ locks }: { readonly locks: readonly CreatedLock[] }) => (
  <DataTable
    caption="Locks that you've just created"
    rows={locks}
    keyOf={({ id }) => id}
    columns={[
      {
        title: "Lock",
        head: true,
        render: ({ id }) => (
          <Link
            href={`/locks/${id}`}
            prefetch={false}
            className="link inline-flex min-h-11 items-center whitespace-nowrap sm:-my-3"
          >
            Lock {id}
          </Link>
        ),
      },
      {
        title: "Beneficiary",
        render: ({ schedule }) => <span className="whitespace-nowrap font-mono text-13">{shortHex(schedule.who)}</span>,
      },
      { title: "Amount", end: true, render: ({ schedule, unit }) => <Amount value={schedule.amount} unit={unit} /> },
      {
        title: "End",
        end: true,
        render: ({ schedule }) => <span className="whitespace-nowrap">{momentText(schedule.end)}</span>,
      },
    ]}
  />
);
