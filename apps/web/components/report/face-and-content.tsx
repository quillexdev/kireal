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

/** The narrowest picture at each step of the layout, in pixels, and the two sizes that the exit value has there. */
const STEPS = [
  { at: 326, sizes: [22, 17], show: "sm:hidden" },
  { at: 590, sizes: [30, 22], show: "hidden sm:inline lg:hidden" },
  { at: 960, sizes: [42, 30], show: "hidden lg:inline" },
] as const;
const GAP = 20;

/** Puts a plain field behind a text, so that no line runs through it. Only the browser knows how wide the text is. */
const Behind = ({ id, color }: { readonly id: string; readonly color: string }) => (
  <filter id={id} x="-4%" y="8%" width="108%" height="84%" colorInterpolationFilters="sRGB">
    <feFlood className={color} result="field" />
    <feMerge>
      <feMergeNode in="field" />
      <feMergeNode in="SourceGraphic" />
    </feMerge>
  </filter>
);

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

  /** The label stands in the streak, or next to it with a line that leads to it. It gets smaller if it has to. */
  const labels = STEPS.map(({ at, sizes, show }) => {
    const needed = (size: number) => Math.max(words[0].length * 9, words[1].length * size * 0.56) + 2 * GAP;
    const isInside = (size: number) => (solid / FIELD) * at >= needed(size);
    const isOutside = (size: number) => (1 - end / FIELD) * at > needed(size) + 24;
    const size = sizes.find((one) => isInside(one) || isOutside(one));
    // Without room on either side, it runs over the end of the streak, and changes its color there.
    return { show, size: size ?? sizes[1], isNext: size !== undefined && !isInside(size) };
  });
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
        <Behind id={`${id}-face`} color="[flood-color:var(--bg)]" />
        <Behind id={`${id}-none`} color="[flood-color:var(--surface)]" />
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
      {/* Only the outer half of the outline is left, so that it doesn't cover the thinnest streaks. */}
      <rect
        width="100%"
        height="100%"
        className={`fill-surface stroke-ink transition-[stroke-width] duration-200 [paint-order:stroke] ${matched ? "[stroke-width:8]" : "[stroke-width:3]"}`}
      />
      {unknown && <rect width="100%" height="100%" fill={`url(#${id}-unknown)`} />}

      {!unknown &&
        labels.map(({ show, size, isNext }) =>
          isNext ? (
            <svg
              key={show}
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
              key={show}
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
        <svg aria-hidden="true" viewBox={`0 0 ${FIELD} ${FIELD}`} preserveAspectRatio="none" width="100%" height="100%">
          <path d={path} className="fill-streak" />
        </svg>
        <g clipPath={`url(#${id}-streak)`}>
          <rect width="100%" height="100%" fill="none" />
          {!unknown &&
            labels.map(({ show, size, isNext }) =>
              isNext ? null : (
                <text
                  key={show}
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

      {unknown && (
        <text
          x="50%"
          y="50%"
          textAnchor="middle"
          dominantBaseline="middle"
          filter={`url(#${id}-none)`}
          className="fill-ink font-medium text-22"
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
        filter={`url(#${id}-face)`}
        className="fill-ink font-medium text-15 sm:text-17"
      >
        {face ? `Face value ${face}` : "Face value"}
      </text>
    </svg>
  );
}
