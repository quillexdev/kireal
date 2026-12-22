import { useId } from "react";
import { FIELD, streakFor } from "@/lib/streak";

interface FaceAndContentProps {
  /** Decides the shape of the streak. */
  readonly hash: string;
  /** Exit value divided by face value, from 0 to 1. Null if nobody quoted this size. */
  readonly share: number | null;
  /** The two values with their units. Without them the picture only explains itself. */
  readonly face?: string;
  readonly exit?: string;
  /** What the picture says, for people who can't see it. */
  readonly label: string;
  /** How much of the streak is drawn, while a browser computes the report again. */
  readonly progress?: number | null;
  /** The browser came to the same result. */
  readonly matched?: boolean;
  /** Draws the streak once when it appears. */
  readonly draw?: boolean;
}

/** The narrowest picture at each step of the layout, in pixels. */
const WIDTHS = [
  { at: 326, size: 22, show: "sm:hidden" },
  { at: 590, size: 30, show: "hidden sm:inline lg:hidden" },
  { at: 960, size: 42, show: "hidden lg:inline" },
] as const;
const GAP = 20;

/**
 * The outline is what the last price says a sale is worth. The streak in it is what the pools would really pay, on the
 * same scale: the filled share of the area is the exit ratio.
 */
export function FaceAndContent({
  hash,
  share,
  face,
  exit,
  label,
  progress = null,
  matched = false,
  draw = false,
}: FaceAndContentProps) {
  const id = useId();
  const unknown = share === null;
  const { path, solid, end } = streakFor(hash, share ?? 0);
  const words = ["Exit value", exit ?? ""] as const;
  const drawn = progress === null ? 1 : Math.max(0, Math.min(1, progress));

  /** The label stands in the streak. If it doesn't fit there, it stands next to it, and a line leads to it. */
  const place = (width: number, size: number) => {
    const needed = Math.max(words[0].length * 9, words[1].length * size * 0.56) + 2 * GAP;
    const fits = (solid / FIELD) * width >= needed;
    return !unknown && !fits && (1 - end / FIELD) * width > needed + 24 ? "outside" : "inside";
  };
  const text = (size: number, x: number) => (
    <>
      <tspan x={x} dy="0" className="font-medium text-15 sm:text-17">
        {words[0]}
      </tspan>
      {words[1] && (
        <tspan x={x} dy={size * 1.12} fontSize={size} fontWeight="500" letterSpacing="-0.01em">
          {words[1]}
        </tspan>
      )}
    </>
  );

  return (
    <svg
      role="img"
      aria-label={label}
      className="block h-56 w-full overflow-visible sm:h-68 lg:h-80"
      data-share={share ?? undefined}
    >
      <defs>
        <clipPath id={`${id}-streak`} clipPathUnits="objectBoundingBox">
          <path d={path} transform={`scale(${1 / FIELD})`} />
        </clipPath>
        <clipPath id={`${id}-drawn`} clipPathUnits="objectBoundingBox">
          <rect width={drawn} height="1" className={draw ? "draw-streak" : undefined} />
        </clipPath>
        <pattern
          id={`${id}-unknown`}
          width="10"
          height="10"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)"
        >
          <path d="M0 0V10" className="stroke-line-strong" strokeWidth="1.5" />
        </pattern>
      </defs>
      <rect width="100%" height="100%" className="fill-surface" />
      {unknown && <rect width="100%" height="100%" fill={`url(#${id}-unknown)`} />}

      {!unknown &&
        WIDTHS.map(({ at, size, show }) =>
          place(at, size) === "outside" ? (
            <svg
              key={at}
              aria-hidden="true"
              x={`${end / 10}%`}
              width="1"
              height="100%"
              overflow="visible"
              className={show}
            >
              <line x1="6" x2="34" y1="50%" y2="50%" className="stroke-streak" strokeWidth="1.5" />
              <text x="42" y="50%" className="fill-streak" transform={`translate(0 ${words[1] ? -size * 0.36 : 5})`}>
                {text(size, 42)}
              </text>
            </svg>
          ) : (
            <text
              key={at}
              x={GAP}
              y="100%"
              className={`fill-streak ${show}`}
              transform={`translate(0 ${-(words[1] ? size * 1.12 : 0) - GAP})`}
            >
              {text(size, GAP)}
            </text>
          ),
        )}

      <g clipPath={`url(#${id}-drawn)`}>
        <rect width="100%" height="100%" fill="none" />
        <svg
          aria-hidden="true"
          viewBox={`0 0 ${FIELD} ${FIELD}`}
          preserveAspectRatio="none"
          width="100%"
          height="100%"
        >
          <path d={path} className="fill-streak" />
        </svg>
        <g clipPath={`url(#${id}-streak)`}>
          <rect width="100%" height="100%" fill="none" />
          {!unknown &&
            WIDTHS.map(({ at, size, show }) =>
              place(at, size) === "outside" ? null : (
                <text
                  key={at}
                  x={GAP}
                  y="100%"
                  className={`fill-on-streak ${show}`}
                  transform={`translate(0 ${-(words[1] ? size * 1.12 : 0) - GAP})`}
                >
                  {text(size, GAP)}
                </text>
              ),
            )}
        </g>
      </g>

      <rect
        width="100%"
        height="100%"
        fill="none"
        className={`stroke-ink transition-[stroke-width] duration-200 ${matched ? "[stroke-width:5]" : "[stroke-width:1.5]"}`}
      />
      {unknown && (
        <text
          x="50%"
          y="50%"
          textAnchor="middle"
          dominantBaseline="middle"
          className="fill-ink stroke-surface font-medium text-22 [paint-order:stroke] [stroke-width:14]"
        >
          Not quoted
        </text>
      )}
      <text
        x="100%"
        y="0"
        textAnchor="end"
        dominantBaseline="middle"
        transform={`translate(${-GAP} 0)`}
        className="fill-ink stroke-bg font-medium text-15 [paint-order:stroke] [stroke-linejoin:round] [stroke-width:12] sm:text-17"
      >
        {/* One piece of text, or the halo of its second half would cover the end of the first. */}
        {face ? `Face value ${face}` : "Face value"}
      </text>
    </svg>
  );
}
