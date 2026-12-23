import { Amount } from "@/components/ui/amount";
import type { Report } from "@/lib/api";
import { bpsText } from "@/lib/format";
import { answerOf, dryText, quoteUnit, tokenUnit } from "@/lib/report";

/** What a report comes down to. It's the first thing on its page. */
export function Answer({ report }: { readonly report: Report }) {
  const { kind, sellable, face, exit, ratio, sold, largest } = answerOf(report);
  const [token, quote] = [tokenUnit(report), quoteUnit(report.quote.asset)];
  const [before, after] = dryText(report);
  const paid = <Amount value={exit} unit={quote} className="text-streak" />;
  const large = "max-w-[25em] font-medium text-30 tracking-[-0.015em] sm:text-42";
  if (kind === "none") return <p className={large}>No pool would quote a sale of this token.</p>;
  if (kind === "part") {
    return (
      <p className={large}>
        The largest sale the pool would quote is {bpsText(largest ?? 0)} of what can be sold, for {paid}.
      </p>
    );
  }
  return (
    <div>
      <p className={large}>
        If all <Amount value={sellable} unit={token} /> that can be sold went to the pools now, sellers would get {paid}
        .
      </p>
      <p className="mt-4 max-w-[40em] text-17 text-muted sm:text-22">
        {ratio && (
          <>
            That's <strong className="font-medium text-ink">{ratio}</strong> of its <Amount value={face} unit={quote} />{" "}
            face value.{" "}
          </>
        )}
        {sold !== null && (
          <>
            {before}
            <Amount value={sold} unit={token} />
            {after}
          </>
        )}
      </p>
    </div>
  );
}
