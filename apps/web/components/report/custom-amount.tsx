"use client";

import { type ReactNode, useEffect, useState } from "react";
import { Amount } from "@/components/ui/amount";
import { Field } from "@/components/ui/field";
import type { Report } from "@/lib/api";
import { errorText } from "@/lib/errors";
import { formatRatio, symbolOf } from "@/lib/format";
import { parseAmount, typedNumber } from "@/lib/parse";
import { dryText, quoteUnit, tokenUnit } from "@/lib/report";
import { useSales, WITHOUT_HOOKED } from "./use-sales";

/** Any other amount. The browser computes it with the same engine, from the same snapshot. */
export function CustomAmount({ report }: { readonly report: Report }) {
  const [text, setText] = useState("");
  const token = tokenUnit(report);
  const amount = parseAmount(text, token.decimals);
  const tooMuch = amount !== null && amount > BigInt(report.supply);
  const wanted = amount !== null && amount > 0n && !tooMuch ? [amount] : [];
  const { sales, error } = useSales(report, wanted);
  const sale = wanted.length > 0 ? sales?.[0] : undefined;

  if (report.pools.length === 0) {
    return (
      <p className="measure text-15 text-muted">
        Custom amounts aren't available, because this token's pools can only be priced by Uniswap's quoter.
      </p>
    );
  }
  const problem = text.trim() !== "" && amount === null ? "Enter a number, such as 1500 or 0.25." : null;
  return (
    <div className="grid grid-cols-1 gap-x-12 gap-y-4 lg:grid-cols-[22rem_minmax(0,1fr)]">
      <Field
        label="Your amount"
        inputMode="decimal"
        placeholder="0.0"
        value={text}
        onChange={(event) => setText(typedNumber(event))}
        unit={<bdi className="truncate">{symbolOf(token)}</bdi>}
        error={tooMuch ? "That's more than the whole supply." : problem}
      />
      <p aria-live="polite" className="measure self-end text-17 lg:min-h-11 lg:pb-2">
        {error !== null && wanted.length > 0 && errorText(error)}
        {sale && <SaleText sale={sale} report={report} />}
        {error === null && wanted.length > 0 && !sale && <AfterAMoment>Computing…</AfterAMoment>}
      </p>
      {report.hookedPools.length > 0 && <p className="measure text-13 text-muted lg:col-span-2">{WITHOUT_HOOKED}</p>}
    </div>
  );
}

/** The first amount needs the report's snapshot. Without a word, that would look broken on a slow connection. */
function AfterAMoment({ children }: { readonly children: ReactNode }) {
  const [isLong, setLong] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLong(true), 300);
    return () => clearTimeout(timer);
  }, []);
  return isLong && <span className="text-muted">{children}</span>;
}

interface SaleTextProps {
  readonly sale: NonNullable<ReturnType<typeof useSales>["sales"]>[number];
  readonly report: Report;
}

function SaleText({ sale, report }: SaleTextProps) {
  const { amount, used, out, spot } = sale;
  const [token, quote] = [tokenUnit(report), quoteUnit(report.quote.asset)];
  const [before, after] = dryText(report);
  const gap = spot - out;
  const impact = formatRatio(gap < 0n ? -gap : gap, spot);
  return (
    <>
      Selling <Amount value={amount} unit={token} /> would get{" "}
      <Amount value={out} unit={quote} className="font-medium text-streak" />
      {impact !== null && `, ${impact} ${gap < 0n ? "above" : "below"} the current price`}.
      {used < amount && (
        <>
          {" "}
          {before}
          <Amount value={used} unit={token} />
          {after}
        </>
      )}
    </>
  );
}
