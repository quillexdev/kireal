"use client";

import { type KeyboardEvent, type ReactNode, useId, useState } from "react";

/** A place in a chart, as a share of its width and height. (0, 0) is where the axes meet. */
export interface Point {
  readonly x: number;
  readonly y: number;
}
export interface Line {
  /** Stands at the end of the line. Empty where there is no room for it. */
  readonly name: string;
  readonly points: readonly Point[];
  readonly tone: "streak" | "ink" | "muted";
  /** Which side of its last point the name stands on. */
  readonly side?: "above" | "below";
  readonly dots?: boolean;
  /** Fills everything below the line. */
  readonly filled?: boolean;
}
export interface Tick {
  readonly at: number;
  readonly text: string;
}
/** What the chart says exactly at one place. It's shown for the pointer and for the arrow keys. */
export interface Reading {
  readonly x: number;
  readonly text: ReactNode;
}
interface ChartProps {
  readonly label: string;
  readonly lines: readonly Line[];
  readonly xTicks: readonly Tick[];
  readonly yTicks: readonly Tick[];
  readonly readings: readonly Reading[];
  /** Which reading is shown when nobody points at one. */
  readonly rest?: number;
  readonly marks?: readonly Tick[];
  /** What the horizontal axis means, below its numbers. */
  readonly axis?: string;
  readonly onPick?: (index: number) => void;
}

const STROKE = { streak: "stroke-streak", ink: "stroke-ink", muted: "stroke-line-strong" };
const FILL = { streak: "fill-streak", ink: "fill-ink", muted: "fill-muted" };
const percent = (share: number) => `${Math.round(share * 10_000) / 100}%`;
const up = (share: number) => percent(1 - share);
const place = ({ x, y }: Point) => `${Math.round(x * 100_000) / 100} ${Math.round((1 - y) * 100_000) / 100}`;

/** Lines on a grid. Names stand at the lines, and exact values above the chart. */
export function Chart({ label, lines, xTicks, yTicks, readings, rest, marks = [], axis, onPick }: ChartProps) {
  const id = useId();
  const [pointed, setPointed] = useState<number | null>(null);
  const shown = pointed ?? rest ?? null;
  const reading = shown === null ? undefined : readings[shown];
  const last = readings.length - 1;

  const move = (event: KeyboardEvent) => {
    const steps: Record<string, number> = {
      ArrowLeft: (shown ?? 1) - 1,
      ArrowRight: (shown ?? -1) + 1,
      Home: 0,
      End: last,
    };
    const next = steps[event.key];
    if (next === undefined || last < 0) return;
    event.preventDefault();
    const index = Math.max(0, Math.min(last, next));
    setPointed(index);
    onPick?.(index);
  };
  /** Each reading owns the strip that is closer to it than to its neighbors. */
  const edge = (index: number) => {
    if (index <= 0) return 0;
    if (index > last) return 1;
    return ((readings[index - 1] as Reading).x + (readings[index] as Reading).x) / 2;
  };

  return (
    <figure className="min-w-0">
      <figcaption id={id} aria-live="polite" className="mb-3 min-h-12 text-15">
        {reading?.text}
      </figcaption>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: the arrow keys move from one value to the next */}
      <div
        role="group"
        aria-label={label}
        aria-describedby={id}
        tabIndex={0}
        onKeyDown={move}
        onBlur={() => setPointed(null)}
        className="pt-5 pb-8"
      >
        <svg
          aria-hidden="true"
          className="block h-56 w-full overflow-visible sm:h-72"
          onPointerLeave={() => setPointed(null)}
        >
          {yTicks.map(({ at, text }) => (
            <g key={at}>
              <line
                x1="0"
                x2="100%"
                y1={up(at)}
                y2={up(at)}
                className={at === 0 ? "stroke-line-strong" : "stroke-line"}
              />
              {at > 0 && (
                <text x="0" y={up(at)} dy="-6" className="fill-muted text-13">
                  {text}
                </text>
              )}
            </g>
          ))}
          {xTicks.map(({ at, text }) => (
            <g key={at}>
              <line
                x1={percent(at)}
                x2={percent(at)}
                y1="100%"
                y2="100%"
                transform="translate(0 0)"
                className="stroke-line-strong"
              />
              <text
                x={percent(at)}
                y="100%"
                dy="20"
                textAnchor={at < 0.03 ? "start" : at > 0.97 ? "end" : "middle"}
                className="fill-muted text-13"
              >
                {text}
              </text>
            </g>
          ))}
          {marks.map(({ at, text }) => (
            <g key={text}>
              <line x1={percent(at)} x2={percent(at)} y1="0" y2="100%" className="stroke-ink" strokeDasharray="2 4" />
              <text
                x={percent(at)}
                y="0"
                dy="-6"
                textAnchor={at < 0.1 ? "start" : at > 0.9 ? "end" : "middle"}
                className="fill-ink text-13"
              >
                {text}
              </text>
            </g>
          ))}
          <svg viewBox="0 0 1000 1000" preserveAspectRatio="none" width="100%" height="100%" overflow="visible">
            {lines.map(({ points, tone, filled }, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: lines have no other identity, and their order never changes
              <g key={index} fill="none">
                {filled && points.length > 1 && (
                  <path
                    d={`M${place({ x: (points[0] as Point).x, y: 0 })}L${points.map(place).join("L")}L${place({ x: (points.at(-1) as Point).x, y: 0 })}Z`}
                    className={`${FILL[tone]} opacity-15`}
                  />
                )}
                <polyline
                  points={points.map(place).join(" ")}
                  className={STROKE[tone]}
                  strokeWidth={tone === "streak" ? 2.5 : 1.5}
                  strokeDasharray={tone === "ink" ? "6 5" : undefined}
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              </g>
            ))}
          </svg>
          {reading && (
            <line x1={percent(reading.x)} x2={percent(reading.x)} y1="0" y2="100%" className="stroke-line-strong" />
          )}
          {lines
            .filter(({ dots }) => dots)
            .map(({ points, tone }, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: see above
              <g key={index}>
                {points.map(({ x, y }) => (
                  <circle
                    key={x}
                    cx={percent(x)}
                    cy={up(y)}
                    r={reading?.x === x ? 6 : 3.5}
                    className={`${FILL[tone]} stroke-bg`}
                    strokeWidth="1.5"
                  />
                ))}
              </g>
            ))}
          {lines.map(({ name, points, tone, side = "above" }) => {
            const end = points.at(-1);
            if (!end || !name) return null;
            return (
              <text
                key={name}
                x={percent(end.x)}
                y={up(end.y)}
                dx="-8"
                dy={side === "above" ? -12 : 26}
                textAnchor="end"
                className={`${FILL[tone]} stroke-bg font-medium text-13 [paint-order:stroke] [stroke-linejoin:round] [stroke-width:5] sm:text-15`}
              >
                {name}
              </text>
            );
          })}
          {readings.map(({ x }, index) => (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the group around the chart handles the keys
            <rect
              key={x}
              x={percent(edge(index))}
              width={percent(Math.max(0, edge(index + 1) - edge(index)))}
              y="0"
              height="100%"
              fill="transparent"
              className={onPick ? "cursor-pointer" : undefined}
              onPointerEnter={() => setPointed(index)}
              onClick={() => onPick?.(index)}
            />
          ))}
        </svg>
      </div>
      {axis && <p className="text-13 text-muted">{axis}</p>}
    </figure>
  );
}

/** The numbers behind a chart. */
export function ChartTable({ children }: { readonly children: ReactNode }) {
  return (
    <details className="mt-4 text-15">
      <summary className="inline-flex min-h-11 items-center text-streak underline decoration-1 underline-offset-4 hover:decoration-2">
        Show as a table
      </summary>
      <div className="mt-3">{children}</div>
    </details>
  );
}
