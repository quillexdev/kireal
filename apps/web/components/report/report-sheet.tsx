"use client";

import { type ReactNode, useState } from "react";
import { Amount } from "@/components/ui/amount";
import { Notice } from "@/components/ui/states";
import { Ago } from "@/components/ui/time";
import type { Report, Token } from "@/lib/api";
import { amountText, bpsText, countText } from "@/lib/format";
import { answerText, checkOf, exitShare, quoteUnit, type SizeView, sizesOf, tokenUnit } from "@/lib/report";
import { Answer } from "./answer";
import { CheckTag } from "./check-tag";
import { FaceAndContent } from "./face-and-content";
import { SectionsLater } from "./sections-later";
import { SizeSlider } from "./size-slider";
import { useRecompute } from "./use-recompute";

interface ReportSheetProps {
  readonly report: Report;
  /** Whether a newer report is on its way. Left out if there will never be one, on the page of a single report. */
  readonly isUpdating?: boolean;
  /** Stands between the answer and the picture. */
  readonly notice?: ReactNode;
  /** The token as it is now. Without it, the page is about one report, and says nothing about the time after it. */
  readonly token?: Token | null;
}

/** Everything about one report. The answer comes first, and the details follow. */
export function ReportSheet({ report, isUpdating, notice, token = null }: ReportSheetProps) {
  const sizes = sizesOf(report);
  const [index, setIndex] = useState(sizes.length - 1);
  const block = countText(Number(report.blockNumber));
  return (
    <div className="sheet pb-12">
      {report.correction && (
        <div className="mb-8">
          <Notice>
            <p className="font-medium">This report was corrected.</p>
            <p>{report.correction}</p>
          </Notice>
        </div>
      )}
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
      <Details key={report.hash} report={report} token={token} sizes={sizes} index={index} onPick={setIndex} />
    </div>
  );
}

interface DetailsProps {
  readonly report: Report;
  readonly token: Token | null;
  readonly sizes: readonly SizeView[];
  readonly index: number;
  readonly onPick: (index: number) => void;
}

function Details({ report, token, sizes, index, onPick }: DetailsProps) {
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
          amount={<Amount value={size.amount} unit={unit} />}
        />
      </div>
      <SectionsLater
        report={report}
        token={token}
        index={index}
        onPick={onPick}
        recompute={recompute}
        onRecompute={startRecompute}
      />
    </>
  );
}
