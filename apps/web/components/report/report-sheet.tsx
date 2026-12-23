"use client";

import { type ReactNode, useState } from "react";
import { later } from "@/components/ui/later";
import { Section } from "@/components/ui/section";
import { Ago } from "@/components/ui/time";
import type { Report } from "@/lib/api";
import { amountText, bpsText, countText } from "@/lib/format";
import { answerText, checkOf, exitShare, quoteUnit, type SizeView, sizesOf, tokenUnit } from "@/lib/report";
import { About } from "./about";
import { Answer } from "./answer";
import { CheckTag } from "./check-tag";
import { Excluded } from "./excluded";
import { ExitCurve } from "./exit-curve";
import { FaceAndContent } from "./face-and-content";
import { Pools } from "./pools";
import { SizeSlider } from "./size-slider";
import { useRecompute } from "./use-recompute";

/** It runs the engine in the browser, so there's nothing in it that the server could draw. */
const CustomAmount = later(
  () => import("./custom-amount").then((module) => module.CustomAmount),
  <div className="min-h-18" />,
);

interface ReportSheetProps {
  readonly report: Report;
  /** Whether a newer report is on its way. Left out if there will never be one, on the page of a single report. */
  readonly isUpdating?: boolean;
  /** Stands between the answer and the picture. */
  readonly notice?: ReactNode;
  /** More about the token as it is now. Without it, the page is about one report that never changes. */
  readonly children?: ReactNode;
}

/** Everything about one report. The answer comes first, and the details follow. */
export function ReportSheet({ report, isUpdating, notice, children }: ReportSheetProps) {
  const sizes = sizesOf(report);
  const [index, setIndex] = useState(sizes.length - 1);
  const block = countText(Number(report.blockNumber));
  return (
    <div className="sheet pb-12">
      <Answer report={report} />
      <p
        className={`mt-6 flex flex-wrap content-start items-baseline gap-x-5 gap-y-1 text-15 text-muted ${
          // The words about an update need another line on a narrow screen. Nothing below may move when they come and go.
          isUpdating === undefined ? "" : "min-h-18 min-[30rem]:min-h-13 md:min-h-0"
        }`}
      >
        <span aria-live="polite">
          {isUpdating ? (
            <>
              Updating. Showing block {block} from <Ago at={report.blockTime} />.
            </>
          ) : (
            <>
              Block {block}, <Ago at={report.blockTime} />
            </>
          )}
        </span>
        <span className="max-md:order-first">
          <CheckTag {...checkOf(report)} />
        </span>
        {report.sources === 1 && <span>Read from one source</span>}
      </p>
      {notice}
      <Details key={report.hash} report={report} sizes={sizes} index={index} onPick={setIndex}>
        {children}
      </Details>
    </div>
  );
}

interface DetailsProps {
  readonly report: Report;
  readonly sizes: readonly SizeView[];
  readonly index: number;
  readonly onPick: (index: number) => void;
  readonly children: ReactNode;
}

function Details({ report, sizes, index, onPick, children }: DetailsProps) {
  const [recompute, startRecompute] = useRecompute(report);
  const [unit, quote] = [tokenUnit(report), quoteUnit(report.quote.asset)];
  const size = sizes[index] as SizeView;
  const isWhole = index === sizes.length - 1;
  const spoken =
    size.exit === null
      ? `No pool would quote a sale of ${bpsText(size.bps)}.`
      : `Selling ${bpsText(size.bps)}, or ${amountText(size.amount, unit)}, would get ${amountText(size.exit, quote)} of ${amountText(size.face, quote)} face value.`;
  const progress = { downloading: 0, running: recompute.at === "running" ? recompute.progress : 0 };
  return (
    <>
      <div className="mt-12">
        <FaceAndContent
          hash={report.hash}
          share={size.exit === null ? null : exitShare(size)}
          face={amountText(size.face, quote)}
          exit={size.exit === null ? "" : amountText(size.exit, quote)}
          label={isWhole ? answerText(report) : spoken}
          progress={recompute.at === "downloading" || recompute.at === "running" ? progress[recompute.at] : null}
          matched={recompute.at === "done" && recompute.outcome === "match"}
          draw={recompute.at === "idle"}
        />
      </div>
      <div className="mt-8">
        <SizeSlider
          sizes={sizes.map(({ bps }) => bps)}
          index={index}
          onChange={onPick}
          spoken={spoken}
          amount={amountText(size.amount, unit)}
        />
      </div>
      <div className="my-10">
        <CustomAmount report={report} />
      </div>

      <Section
        title="Exit curve"
        note="What the pools would pay for sales of different sizes, next to what the last price says they're worth."
      >
        <ExitCurve report={report} index={index} onPick={onPick} />
      </Section>
      <Section title="Pools">
        <Pools report={report} index={index} />
      </Section>
      <Section title="What isn't counted" note="Nobody can sell these tokens now, so the report leaves them out.">
        <Excluded report={report} />
      </Section>
      {children}
      <Section title="About this report">
        <About report={report} recompute={recompute} onRecompute={startRecompute} />
      </Section>
      <Section title="Limits">
        <p className="measure">
          Kireal reads pools, not the token's own rules. A token can still tax, limit or block transfers. New buyers,
          other exchanges and gas aren't included. The amounts are for the best route we found.
        </p>
      </Section>
    </>
  );
}
