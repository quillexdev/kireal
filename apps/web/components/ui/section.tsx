import type { ReactNode } from "react";

interface SectionProps {
  readonly title: string;
  readonly id?: string;
  /** Stands below the title, in the narrow column. */
  readonly note?: ReactNode;
  readonly children: ReactNode;
}

/** A part of a sheet: what it is on the left, and what was found on the right. */
export function Section({ title, id, note, children }: SectionProps) {
  return (
    <section
      id={id}
      aria-label={title}
      className="grid grid-cols-1 gap-x-12 gap-y-5 border-t border-line py-8 sm:py-10 lg:grid-cols-[15rem_minmax(0,1fr)]"
    >
      <div>
        <h2 className="text-22">{title}</h2>
        {note && <div className="mt-2 max-w-[40ch] text-pretty text-15 text-muted">{note}</div>}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

/** Pairs of a name and a value, one per line. */
export function Facts({ items }: { readonly items: readonly (readonly [string, ReactNode] | null | false)[] }) {
  return (
    <dl className="text-15">
      {items
        .filter((item) => item !== null && item !== false)
        .map(([name, value]) => (
          <div
            key={name}
            className="grid grid-cols-1 gap-x-6 border-line border-b py-2.5 first:border-t sm:grid-cols-[13rem_minmax(0,1fr)]"
          >
            <dt className="text-muted">{name}</dt>
            <dd className="min-w-0">{value}</dd>
          </div>
        ))}
    </dl>
  );
}
