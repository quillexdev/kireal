"use client";

import { type ReactNode, useId } from "react";
import { bpsText } from "@/lib/format";

interface SizeSliderProps {
  readonly sizes: readonly number[];
  readonly index: number;
  readonly onChange: (index: number) => void;
  /** The chosen size in words, for people who can't see the picture. */
  readonly spoken: string;
  /** The chosen size as an amount. */
  readonly amount: ReactNode;
}

/** How much is sold, at the eight sizes that every report has. */
export function SizeSlider({ sizes, index, onChange, spoken, amount }: SizeSliderProps) {
  const id = useId();
  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-6">
        <label htmlFor={id} className="font-medium text-15">
          Sale size
        </label>
        <p className="text-15" aria-hidden="true">
          <span className="font-medium">{bpsText(sizes[index] ?? 0)}</span>
          <span className="text-muted"> of what can be sold · </span>
          {amount}
        </p>
      </div>
      <input
        id={id}
        type="range"
        min={0}
        max={sizes.length - 1}
        step={1}
        value={index}
        onChange={(event) => onChange(Number(event.target.value))}
        aria-valuetext={spoken}
        className="slider mt-1"
      />
      <div aria-hidden="true" className="flex justify-between px-3 text-13 text-muted">
        {sizes.map((bps, at) => (
          <span key={bps} className={`flex w-0 justify-center ${at === index ? "font-medium text-ink" : ""}`}>
            {bpsText(bps)}
          </span>
        ))}
      </div>
    </div>
  );
}
