import type { ReactNode } from "react";

export interface Column<Row> {
  readonly title: string;
  readonly render: (row: Row, index: number) => ReactNode;
  /** Numbers stand at the end of their column. */
  readonly end?: boolean;
  /** What a row is about. On a phone it's the heading of the row. */
  readonly head?: boolean;
}
interface DataTableProps<Row> {
  readonly caption: string;
  readonly columns: readonly Column<Row>[];
  readonly rows: readonly Row[];
  readonly keyOf: (row: Row, index: number) => string | number;
}

/**
 * A table that turns into a list on a phone. The roles are written out, because browsers drop them from a table that is
 * laid out in another way. Between a phone and a tablet the columns stand closer together, or the widest table, the one
 * of a report's pools, would be wider than the page.
 */
export function DataTable<Row>({ caption, columns, rows, keyOf }: DataTableProps<Row>) {
  return (
    // biome-ignore-start lint/a11y/noRedundantRoles: see above
    <table role="table" className="block w-full border-collapse text-15 sm:table">
      <caption className="sr-only">{caption}</caption>
      <thead role="rowgroup" className="sr-only sm:not-sr-only sm:table-header-group">
        <tr role="row">
          {columns.map(({ title, end }) => (
            <th
              key={title}
              role="columnheader"
              scope="col"
              className={`border-line-strong border-b pr-3 pb-2 align-bottom font-normal text-13 text-muted last:pr-0 md:pr-6 ${end ? "text-right" : "text-left"}`}
            >
              {title}
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup" className="block sm:table-row-group">
        {rows.map((row, index) => (
          <tr
            key={keyOf(row, index)}
            role="row"
            className="block border-line border-b py-3 first:border-t sm:table-row sm:first:border-t-0"
          >
            {columns.map(({ title, render, end, head }) => {
              const content = render(row, index);
              // On a phone only the title would be left of an empty cell. It's still there for its place in the row.
              const isEmpty = content === null || content === "";
              return (
                <td
                  key={title}
                  role="cell"
                  className={`flex min-w-0 items-baseline justify-between gap-6 py-1 align-baseline sm:table-cell sm:py-3 sm:pr-3 sm:last:pr-0 md:pr-6 ${end ? "sm:text-right" : ""} ${head ? "text-17 sm:text-15" : ""} ${isEmpty ? "max-sm:sr-only" : ""}`}
                >
                  {!head && (
                    <span aria-hidden="true" className="shrink-0 text-13 text-muted sm:hidden">
                      {title}
                    </span>
                  )}
                  <span className={`min-w-0 ${head ? "font-medium" : "max-sm:text-right"}`}>{content}</span>
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
    // biome-ignore-end lint/a11y/noRedundantRoles: see above
  );
}
