"use client";

import { type ReactNode, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Amount } from "@/components/ui/amount";
import { Button } from "@/components/ui/button";
import { CrossIcon, PlusIcon } from "@/components/ui/icons";
import { ASSETS } from "@/lib/api";
import {
  isUnfinished,
  MAX_TEXT,
  MAX_TRADES,
  priceLabel,
  priceOf,
  type Run,
  TOKENS,
  type Trade,
  type TypedTrade,
} from "@/lib/curve";
import { formatRatio } from "@/lib/format";
import { typedNumber } from "@/lib/parse";

interface CurveTradesProps {
  readonly typed: readonly TypedTrade[];
  readonly run: Run;
  readonly onChange: (trades: readonly TypedTrade[]) => void;
}

/** Buys and sells, one after another, and what buyers have left if everyone goes. */
export function CurveTrades({ typed, run, onChange }: CurveTradesProps) {
  const box = useRef<HTMLDivElement>(null);
  const focus = (selector: string) => box.current?.querySelector<HTMLElement>(selector)?.focus();
  const add = (kind: TypedTrade["kind"]) => {
    // The new line has to be there before it can have the focus.
    flushSync(() => onChange([...typed, { kind, amount: "" }]));
    focus("li:last-child input");
  };
  const remove = (index: number) => {
    flushSync(() => onChange(typed.filter((_, i) => i !== index)));
    // The button that was just used is gone if this was the last line.
    if (index === typed.length - 1) focus("li:last-child button, [data-add]");
  };
  const isFull = typed.length >= MAX_TRADES;
  const { paid, back } = run;
  return (
    <div ref={box}>
      {typed.length > 0 && (
        <div className="mb-4 lg:grid lg:grid-cols-[1.5rem_minmax(12rem,1fr)_auto_auto_auto_2.75rem] lg:gap-x-2">
          <div
            aria-hidden="true"
            className="col-span-full hidden border-line-strong border-b pb-1.5 text-13 text-muted lg:grid lg:grid-cols-subgrid"
          >
            <span className="col-start-2">Trade</span>
            <span className="pl-5 text-right">Gets</span>
            <span className="pl-5 text-right">Fee</span>
            <span className="pl-5 text-right">Price after</span>
          </div>
          <ol className="border-line border-t lg:col-span-full lg:grid lg:grid-cols-subgrid lg:border-t-0">
            {typed.map((trade, index) => (
              <Line
                // biome-ignore lint/suspicious/noArrayIndexKey: a line is what stands at its place
                key={index}
                n={index + 1}
                typed={trade}
                result={run.trades[index] ?? null}
                onChange={(amount) => onChange(typed.map((one, i) => (i === index ? { ...one, amount } : one)))}
                onRemove={() => remove(index)}
              />
            ))}
          </ol>
        </div>
      )}
      <div className="flex flex-wrap items-start gap-3">
        <Button
          data-add
          onClick={() => add("buy")}
          reason={isFull ? `This list takes up to ${MAX_TRADES} trades.` : null}
        >
          <PlusIcon />
          Add a buy
        </Button>
        {typed.length > 0 && !isFull && (
          <Button onClick={() => add("sell")}>
            <PlusIcon />
            Add a sell
          </Button>
        )}
      </div>
      <div aria-live="polite">
        {paid > 0n && (
          <p className="mt-8 max-w-[30em] text-22">
            If everyone sold back:{" "}
            <Amount value={back} unit={ASSETS.ETH} className="whitespace-nowrap font-medium text-streak" />,{" "}
            {formatRatio(back, paid)} of what buyers put in.
            {paid > back && " The rest is fees."}
          </p>
        )}
      </div>
    </div>
  );
}

interface LineProps {
  readonly n: number;
  readonly typed: TypedTrade;
  readonly result: Trade | string | null;
  readonly onChange: (amount: string) => void;
  readonly onRemove: () => void;
}

function Line({ n, typed: { kind, amount }, result, onChange, onRemove }: LineProps) {
  const id = useId();
  const isBuy = kind === "buy";
  const [isTyping, setTyping] = useState(false);
  const trade = typeof result === "string" ? null : result;
  const problem = typeof result === "string" && !(isTyping && isUnfinished(amount)) ? result : null;
  const isLast = trade !== null && trade.spare > 0n;
  return (
    <li className="grid grid-cols-[1.5rem_minmax(0,1fr)_2.75rem] items-center gap-x-2 border-line border-b py-2 lg:col-span-full lg:grid-cols-subgrid">
      <span className="text-13 text-muted">{n}</span>
      <div
        className={`flex min-h-11 items-stretch rounded-control border bg-surface text-15 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-streak ${problem ? "border-danger" : "border-line-strong"}`}
      >
        <label htmlFor={id} className="flex shrink-0 items-center pl-3 text-muted">
          {isBuy ? "Buy with" : "Sell"}
        </label>
        <input
          id={id}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          maxLength={MAX_TEXT}
          aria-label={`Trade ${n}, ${isBuy ? "buy with ETH" : "sell tokens"}`}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem || isLast ? `${id}-note` : undefined}
          placeholder={isBuy ? "0.0" : "0"}
          value={amount}
          onChange={(event) => onChange(typedNumber(event))}
          onFocus={() => setTyping(true)}
          onBlur={() => setTyping(false)}
          className="w-full min-w-0 bg-transparent px-2 outline-none"
        />
        <span className="flex shrink-0 items-center pr-3 text-muted">{isBuy ? "ETH" : "tokens"}</span>
      </div>
      <button
        type="button"
        onClick={onRemove}
        aria-label={`Remove trade ${n}`}
        className="flex size-11 items-center justify-center text-muted hover:text-ink lg:col-start-6 lg:row-start-1"
      >
        <CrossIcon />
      </button>
      {trade && (
        <dl className="col-start-2 mt-2 text-15 lg:col-span-3 lg:col-start-3 lg:row-start-1 lg:mt-0 lg:grid lg:grid-cols-subgrid lg:items-center">
          <Result name="Gets">
            <Amount value={trade.out} unit={isBuy ? TOKENS : ASSETS.ETH} className={isBuy ? "" : "text-streak"} />
          </Result>
          <Result name="Fee">
            <Amount value={trade.fee} unit={ASSETS.ETH} />
          </Result>
          <Result name="Price after">{priceLabel(priceOf(trade.after))}</Result>
        </dl>
      )}
      {(problem || isLast) && (
        <p
          id={`${id}-note`}
          className={`col-start-2 mt-1.5 text-13 lg:col-span-4 lg:col-start-2 ${problem ? "text-danger" : "text-muted"}`}
        >
          {problem ?? (
            <>
              This buys every token that's left, for only <Amount value={trade?.used ?? 0n} unit={ASSETS.ETH} />.
            </>
          )}
        </p>
      )}
    </li>
  );
}

function Result({ name, children }: { readonly name: string; readonly children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 py-0.5 lg:block lg:pl-5 lg:text-right">
      <dt className="text-13 text-muted lg:sr-only">{name}</dt>
      <dd className="ml-auto">{children}</dd>
    </div>
  );
}
