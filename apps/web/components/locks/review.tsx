import { memo } from "react";
import { Amount } from "@/components/ui/amount";
import { Facts } from "@/components/ui/section";
import { formatExact, momentText, plural, symbolOf, type Unit } from "@/lib/format";
import { vestedAt } from "@/lib/timeline";
import type { ReadyLine } from "./lines";
import { ScheduleChart, VestingTable } from "./schedule-chart";

interface ReviewProps {
  readonly lines: readonly ReadyLine[];
  readonly token: Unit;
  readonly minute: number;
}
/** What all lines come to together. */
export const Review = memo(function Review({ lines, token, minute }: ReviewProps) {
  const schedules = lines.map(({ schedule }) => schedule);
  const sum = (amounts: readonly bigint[]) => amounts.reduce((all, amount) => all + amount, 0n);
  const total = sum(schedules.map(({ amount }) => amount));
  const free = sum(schedules.map((schedule) => vestedAt(schedule, minute)));
  const addresses = new Set(schedules.map(({ who }) => who)).size;
  return (
    <>
      <ScheduleChart
        label="How much vests over time"
        groups={[{ name: "All locks", schedules }]}
        unit={token}
        now={minute}
      />
      <VestingTable caption="How much vests over time" schedules={schedules} unit={token} />
      <div className="mt-6">
        <Facts
          items={[
            [
              "Total",
              <strong key="total" className="break-all font-medium">
                {formatExact(total, token.decimals)} <bdi>{symbolOf(token)}</bdi>
              </strong>,
            ],
            ["Locks", `${plural(lines.length, "lock")} for ${plural(addresses, "address", "addresses")}`],
            ["Nothing vests before", momentText(Math.min(...schedules.map(({ cliff }) => cliff)))],
            ["All vested by", momentText(Math.max(...schedules.map(({ end }) => end)))],
            free > 0n && ["Free right away", <Amount key="free" value={free} unit={token} />],
          ]}
        />
      </div>
    </>
  );
});
