import type { Difference } from "@kireal/chain";
import { Fragment } from "react";
import { countText, shortHex } from "@/lib/format";

/** The rest would only repeat itself. */
const MAX_SHOWN = 20;

/** What the first word of a line in a snapshot stands for. */
const NAMES: Readonly<Record<string, string>> = {
  chain: "Chain",
  block: "Block and time",
  token: "Token",
  quote: "Sold for",
  supply: "Supply",
  x: "Not counted",
  p: "Pool",
  i: "Tick",
  h: "Hooked pool",
  q: "Quote",
};

/** Every line that isn't the same in the published snapshot and in what a node says. */
export function Differences({ differences }: { readonly differences: readonly Difference[] }) {
  const more = differences.length - MAX_SHOWN;
  return (
    <>
      <ol aria-label="Lines that aren't the same" className="mt-6">
        {differences.slice(0, MAX_SHOWN).map(({ published, read, pool }) => {
          const line = published ?? read ?? "";
          const [name = "", about = ""] = line.split(",");
          const isInPool = name === "i" || name === "q";
          return (
            <li key={`${pool} ${name} ${about}`} className="border-line border-b py-3 first:border-t">
              <p className="font-medium text-15">
                {NAMES[name] ?? name}
                {pool && (
                  <span className="font-normal text-muted">
                    {isInPool ? " in pool " : " "}
                    <span className="font-mono text-[0.92em]">{shortHex(pool)}</span>
                  </span>
                )}
              </p>
              <dl className="mt-1 grid gap-x-6 gap-y-1 text-15 sm:grid-cols-[8rem_minmax(0,1fr)]">
                <dt className="text-muted">Published</dt>
                <dd className="break-all font-mono text-13">
                  <Marked line={published} other={read} />
                </dd>
                <dt className="text-muted">From the node</dt>
                <dd className="break-all font-mono text-13">
                  <Marked line={read} other={published} />
                </dd>
              </dl>
            </li>
          );
        })}
      </ol>
      {more > 0 && <p className="mt-3 text-15 text-muted">And {countText(more)} more.</p>}
    </>
  );
}

/** A line of a snapshot. The parts that aren't the same in the other one stand out. */
function Marked({ line, other }: { readonly line: string | null; readonly other: string | null }) {
  if (line === null) return <span className="font-sans text-15">This line isn't there</span>;
  const others = other?.split(",");
  return line.split(",").map((part, i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: a part is what stands at its place
    <Fragment key={i}>
      {i > 0 && ","}
      {others && others[i] !== part ? (
        <mark className="bg-transparent font-medium text-danger underline decoration-2 underline-offset-2">{part}</mark>
      ) : (
        part
      )}
    </Fragment>
  ));
}
