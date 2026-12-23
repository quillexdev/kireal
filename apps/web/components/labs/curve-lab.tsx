"use client";

import { type ChangeEvent, useState } from "react";
import { Amount } from "@/components/ui/amount";
import { CopyTextButton } from "@/components/ui/copy";
import { Field } from "@/components/ui/field";
import { Section } from "@/components/ui/section";
import { ASSETS } from "@/lib/api";
import {
  type CurveField,
  costOfAll,
  isUnfinished,
  type LaunchCurve,
  MAX_TEXT,
  priceLabel,
  priceOf,
  readCurve,
  readTyped,
  riseText,
  runTrades,
  TOKENS,
  type TypedCurve,
  writeTyped,
} from "@/lib/curve";
import { typedNumber } from "@/lib/parse";
import { site } from "@/lib/site";
import { hashOf, useUrlState } from "@/lib/url-state";
import { CurveChart } from "./curve-chart";
import { CurveTrades } from "./curve-trades";

const LARGE = "max-w-[25em] font-medium text-30 tracking-[-0.015em] sm:text-42";
const SECOND = "mt-4 max-w-[40em] text-17 text-muted sm:text-22";

/** The numbers of a curve on the left, and what they come to on the right. The URL keeps all of them. */
export function CurveLab() {
  const [values, write] = useUrlState();
  /** Where somebody is typing. "0." is no mistake on the way to 0.25. */
  const [active, setActive] = useState<CurveField | null>(null);
  const typed = readTyped(values);
  const { start, curve, problems } = readCurve(typed);
  const run = curve && runTrades(curve, typed.trades);
  const change = (next: TypedCurve) => write(writeTyped(next));
  const hash = hashOf(writeTyped(typed));
  const field = (name: CurveField) => ({
    value: typed[name],
    error: active === name && isUnfinished(typed[name]) ? null : problems[name],
    maxLength: MAX_TEXT,
    inputMode: "decimal" as const,
    onChange: (event: ChangeEvent<HTMLInputElement>) => change({ ...typed, [name]: typedNumber(event) }),
    onFocus: () => setActive(name),
    onBlur: () => setActive(null),
  });
  return (
    <>
      <div className="mt-8 grid gap-x-12 gap-y-10 border-line border-t py-8 sm:py-10 lg:grid-cols-[15rem_minmax(0,1fr)] lg:grid-rows-[auto_1fr] lg:gap-y-6">
        <div className="grid grid-cols-2 content-start gap-x-3 gap-y-5 sm:gap-x-4 lg:grid-cols-1">
          <Field label="Virtual ETH" unit="ETH" placeholder="0.0" {...field("eth")} />
          <Field label="Virtual tokens" placeholder="0" {...field("tokens")} />
          <p className="measure col-span-full text-13 text-muted">
            Virtual reserves are ETH and tokens that the curve only pretends to hold, so that it has a price before
            anyone buys.
          </p>
          <Field label="Tokens for sale" placeholder="0" {...field("sale")} />
          <Field label="Fee" unit="%" placeholder="0.0" hint="Taken from every buy and sell." {...field("fee")} />
        </div>
        {hash !== "" && (
          // On a phone it would stand between the numbers and their answer.
          <div className="max-lg:order-last">
            <CopyTextButton text={`${site.url}/lab/curve#${hash}`}>Copy link</CopyTextButton>
          </div>
        )}
        <div className="min-w-0 lg:col-start-2 lg:row-span-2 lg:row-start-1">
          <div aria-live="polite">
            {curve ? (
              <Answer curve={curve} />
            ) : (
              <>
                <p className={`${LARGE} text-muted`}>
                  Enter the {start ? "tokens for sale" : "starting reserves"} to draw the curve.
                </p>
                {start && <p className={SECOND}>The first price would be {priceLabel(priceOf(start))}.</p>}
              </>
            )}
          </div>
          {curve && run && (
            <div className="mt-10">
              <CurveChart curve={curve} now={run.now} />
            </div>
          )}
        </div>
      </div>
      {run && (
        <Section
          title="Buys and sells"
          note="Add them one by one to see what each would pay. Every trade starts where the one before it ended."
        >
          <CurveTrades typed={typed.trades} run={run} onChange={(trades) => change({ ...typed, trades })} />
        </Section>
      )}
    </>
  );
}

function Answer({ curve }: { readonly curve: LaunchCurve }) {
  const { start, end, feeBps } = curve;
  return (
    <>
      <p className={LARGE}>
        Selling all <Amount value={start.y - end.y} unit={TOKENS} className="whitespace-nowrap" /> would collect{" "}
        <Amount value={end.x - start.x} unit={ASSETS.ETH} className="whitespace-nowrap text-streak" />.
      </p>
      <p className={SECOND}>
        The price would go from {priceLabel(priceOf(start))} to {priceLabel(priceOf(end))}, {riseText(curve)}.
        {feeBps > 0n && (
          <>
            {" "}
            With fees, buyers would pay about{" "}
            <Amount value={costOfAll(curve)} unit={ASSETS.ETH} className="whitespace-nowrap" />.
          </>
        )}
      </p>
    </>
  );
}
