"use client";

import { type PointerEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";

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
  /** How much lower the name stands, as a share of the height, so that a steep line doesn't run through it. */
  readonly drop?: number;
  /** A dot at every point, or only at the one that is shown. */
  readonly dots?: "all" | "shown";
  /** Fills everything below the line. */
  readonly filled?: boolean;
}
export interface Tick {
  readonly at: number;
  readonly text: string;
  /** Left out on a phone, where not all of them have room. */
  readonly minor?: boolean;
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
  /** From left to right, and at least one. */
  readonly readings: readonly Reading[];
  /** Which reading is shown when nobody points at one. */
  readonly rest: number;
  readonly marks?: readonly Tick[];
  /** What the horizontal axis means, below its numbers. */
  readonly axis?: string;
  readonly onPick?: (index: number) => void;
  /** Every point leads somewhere. A click or a tap opens the nearest one, and Enter the one that is shown. */
  readonly onOpen?: (index: number) => void;
  /** What opening a point does, below the chart. */
  readonly hint?: string;
}

/** Whoever moves further than so many pixels, or rests a finger for longer than so many milliseconds, only reads. */
const CLICK = { pixels: 10, ms: 500 } as const;

const STROKE = { streak: "stroke-streak", ink: "stroke-ink", muted: "stroke-line-strong" };
const FILL = { streak: "fill-streak", ink: "fill-ink", muted: "fill-muted" };
const HALO = "stroke-bg [paint-order:stroke] [stroke-linejoin:round] [stroke-width:5]";
const percent = (share: number) => `${Math.round(share * 10_000) / 100}%`;
const up = (share: number) => percent(1 - share);
const place = ({ x, y }: Point) => `${Math.round(x * 100_000) / 100} ${Math.round((1 - y) * 100_000) / 100}`;
const area = (points: readonly Point[]) => {
  const [first, last] = [points[0], points.at(-1)];
  if (!first || !last) return "";
  return `M${place({ x: first.x, y: 0 })}L${points.map(place).join("L")}L${place({ x: last.x, y: 0 })}Z`;
};

/** Near an end of the axis a label starts or ends at its place, so that it stays inside. A phone has less room for it. */
function anchorOf({ at, text }: Tick): string {
  const half = text.length * 3.4;
  const [edge, phoneEdge] = [half / 590, half / 320];
  if (at < edge) return "[text-anchor:start]";
  if (at > 1 - edge) return "[text-anchor:end]";
  if (at < phoneEdge) return "max-sm:[text-anchor:start]";
  if (at > 1 - phoneEdge) return "max-sm:[text-anchor:end]";
  return "";
}

/** Lines on a grid. Names stand at the lines, and exact values above the chart. */
export function Chart(props: ChartProps) {
  const { label, lines, xTicks, yTicks, readings, rest, marks = [], axis, onPick, onOpen, hint } = props;
  const id = useId();
  const caption = useRef<HTMLElement>(null);
  const control = useRef<HTMLInputElement>(null);
  const [pointed, setPointed] = useState<number | null>(null);
  /** Where and when the pointer went down, for as long as that can still become a click. */
  const pressed = useRef<{ readonly x: number; readonly y: number; readonly since: number } | null>(null);
  const last = readings.length - 1;
  const shown = Math.max(0, Math.min(last, pointed ?? rest));
  const reading = readings[shown];

  // Whoever can't see the chart hears what stands above it.
  useEffect(() => control.current?.setAttribute("aria-valuetext", caption.current?.textContent ?? ""));

  const choose = (index: number) => {
    setPointed(index);
    onPick?.(index);
  };
  const nearest = ({ clientX, currentTarget }: PointerEvent<HTMLInputElement>) => {
    const { left, width } = currentTarget.getBoundingClientRect();
    const away = readings.map(({ x }) => Math.abs(x - (clientX - left) / width));
    return away.indexOf(Math.min(...away));
  };
  const isClick = ({ clientX, clientY, pointerType, timeStamp }: PointerEvent) => {
    if (!pressed.current) return false;
    const { x, y, since } = pressed.current;
    // A mouse reads without its button, so it may take its time.
    const isShort = pointerType === "mouse" || timeStamp - since < CLICK.ms;
    return isShort && Math.hypot(clientX - x, clientY - y) < CLICK.pixels;
  };

  return (
    <figure className="min-w-0">
      <figcaption ref={caption} className="mb-2 min-h-12 text-15">
        {reading?.text}
      </figcaption>
      <div className="relative mt-5 mb-8 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-streak">
        <svg aria-hidden="true" className="block h-56 w-full overflow-visible sm:h-72">
          {yTicks.map(({ at }) => (
            <line
              key={at}
              x1="0"
              x2="100%"
              y1={up(at)}
              y2={up(at)}
              className={at === 0 ? "stroke-line-strong" : "stroke-line"}
            />
          ))}
          {marks.map(({ at, text }) => (
            <line
              key={text}
              x1={percent(at)}
              x2={percent(at)}
              y1="0"
              y2="100%"
              className="stroke-ink"
              strokeDasharray="2 4"
            />
          ))}
          {reading && (
            <line x1={percent(reading.x)} x2={percent(reading.x)} y1="0" y2="100%" className="stroke-line-strong" />
          )}
          {/* These come after the lines that can cross them, and before the ones that matter more. */}
          {yTicks
            .filter(({ at }) => at > 0)
            .map(({ at, text }) => (
              <text key={at} x="0" y={up(at)} dy="-6" className={`fill-muted ${HALO} text-13`}>
                {text}
              </text>
            ))}
          {xTicks.map((tick) => (
            <text
              key={tick.at}
              x={percent(tick.at)}
              y="100%"
              dy="20"
              textAnchor="middle"
              className={`fill-muted text-13 ${anchorOf(tick)} ${tick.minor ? "max-sm:hidden" : ""}`}
            >
              {tick.text}
            </text>
          ))}
          <svg
            aria-hidden="true"
            viewBox="0 0 1000 1000"
            preserveAspectRatio="none"
            width="100%"
            height="100%"
            overflow="visible"
          >
            {lines.map(({ points, tone, filled }, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: lines have no other identity, and their order never changes
              <g key={index} fill="none">
                {filled && points.length > 1 && <path d={area(points)} className={`${FILL[tone]} opacity-15`} />}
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
          {marks.map(({ at, text }) => (
            <text
              key={text}
              x={percent(at)}
              y="0"
              dy="-6"
              textAnchor={at < 0.1 ? "start" : at > 0.9 ? "end" : "middle"}
              className="fill-ink text-13"
            >
              {text}
            </text>
          ))}
          {lines
            .filter(({ dots }) => dots)
            .map(({ points, tone, dots }, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: see above
              <g key={index}>
                {points.map(({ x, y }, i) => {
                  const isShown = reading?.x === x;
                  if (dots === "shown" && !isShown) return null;
                  return (
                    <circle
                      // biome-ignore lint/suspicious/noArrayIndexKey: two points can be at the same place
                      key={i}
                      cx={percent(x)}
                      cy={up(y)}
                      r={isShown ? 6 : 3.5}
                      className={`${FILL[tone]} stroke-bg`}
                      strokeWidth="1.5"
                    />
                  );
                })}
              </g>
            ))}
          {lines.map(({ name, points, tone, side = "above", drop = 0 }) => {
            const end = points.at(-1);
            if (!end || !name) return null;
            return (
              <text
                key={name}
                x={percent(end.x)}
                y={up(end.y - drop)}
                dx="-8"
                dy={side === "above" ? -12 : 26}
                textAnchor="end"
                className={`${FILL[tone]} ${HALO} font-medium text-13 sm:text-15`}
              >
                {name}
              </text>
            );
          })}
        </svg>
        {/* The browser's own slider lies over the chart. It brings the arrow keys, Home and End with it. */}
        <input
          ref={control}
          type="range"
          aria-label={label}
          aria-describedby={hint && id}
          min={0}
          max={last}
          step={1}
          value={shown}
          onChange={(event) => choose(Number(event.target.value))}
          onBlur={() => setPointed(null)}
          onKeyDown={({ key }) => key === "Enter" && onOpen?.(shown)}
          // A screen reader clicks without a pointer, and means the point that it has just read out.
          onClick={({ detail }) => detail === 0 && onOpen?.(shown)}
          onPointerMove={(event) => {
            setPointed(nearest(event));
            if (!isClick(event)) pressed.current = null;
          }}
          onPointerLeave={() => {
            setPointed(null);
            pressed.current = null;
          }}
          onPointerDown={(event) => {
            const { clientX: x, clientY: y, timeStamp: since, isPrimary, button } = event;
            // Its own steps are even, and the readings of a chart aren't.
            event.preventDefault();
            choose(nearest(event));
            pressed.current = isPrimary && button === 0 ? { x, y, since } : null;
          }}
          // On a phone, browsers don't turn a tap on a slider into a click.
          onPointerUp={(event) => {
            const opens = isClick(event);
            pressed.current = null;
            if (opens) onOpen?.(nearest(event));
          }}
          className={`absolute inset-0 m-0 size-full touch-pan-y opacity-0 ${onPick || onOpen ? "cursor-pointer" : "cursor-crosshair"}`}
        />
      </div>
      {axis && <p className="text-13 text-muted">{axis}</p>}
      {hint && (
        <p id={id} className="text-13 text-muted">
          {hint}
        </p>
      )}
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
