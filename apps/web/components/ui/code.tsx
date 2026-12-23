import { Fragment } from "react";
import { CopyButton } from "./copy";

/**
 * Where a line that's too long breaks: after a slash of a path and before the parameters of a function, but never inside
 * an option such as `--api`.
 */
const PARTS = /(^(?:function|event) \w+\((?=\w)|[\w}]\/(?=[\w{])|\B--?\w[\w-]*)/;

/** A long line wraps, and what doesn't fit is indented below it. */
function Line({ children }: { readonly children: string }) {
  const parts = children.split(PARTS).map((part, place) => {
    if (place % 2 === 0) return part;
    return /[/(]$/.test(part) ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: the parts of a line never move
      <Fragment key={place}>
        {part}
        <wbr />
      </Fragment>
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: see above
      <span key={place} className="whitespace-nowrap">
        {part}
      </span>
    );
  });
  return <span className="block min-h-lh pl-8 -indent-8">{parts}</span>;
}

/** Text to copy into a terminal or an editor. */
export function CodeBlock({ children, what = "code" }: { readonly children: string; readonly what?: string }) {
  const text = children.trim();
  return (
    <div className="flex items-start border border-line bg-surface">
      <pre className="min-w-0 flex-1 whitespace-pre-wrap p-4 font-mono text-13 leading-relaxed [font-variant-ligatures:none]">
        <code>
          {text.split("\n").map((line, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: neither do the lines
            <Line key={index}>{line}</Line>
          ))}
        </code>
      </pre>
      <span className="shrink-0 pt-4 pr-1">
        <CopyButton text={text} what={what} />
      </span>
    </div>
  );
}
