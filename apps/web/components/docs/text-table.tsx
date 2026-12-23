import { Children, isValidElement, type ReactElement, type ReactNode } from "react";

interface Part {
  readonly children?: ReactNode;
  /** MDX writes the alignment of a column here. */
  readonly style?: { readonly textAlign?: string };
}
const partsOf = (node: ReactNode) =>
  Children.toArray(node).filter((child): child is ReactElement<Part> => isValidElement(child));
const cellsOf = (row: ReactElement<Part> | undefined) => partsOf(row?.props.children).map(({ props }) => props);
const isEnd = (cell: Part | undefined) => cell?.style?.textAlign === "right";
/** How a cell looks below the name of its row, on a phone. */
function lookOf(cell: Part): string {
  if (cell.children === undefined) return "hidden";
  return isEnd(cell) ? "flex items-baseline justify-between" : "block";
}
/** A link that is all there is in a cell is easier to touch if it's as high as the row. */
const LINK_ALONE = "[&>a]:-my-3 [&>a]:block [&>a]:py-3";

/**
 * A table of a text. The first cell says what a row is about. On a phone each row becomes a block, in which the other
 * cells follow below each other. Columns that are aligned to the right hold numbers.
 */
export function TextTable({ children }: { readonly children?: ReactNode }) {
  const [head, body] = partsOf(children);
  const titles = cellsOf(partsOf(head?.props.children)[0]);
  const rows = partsOf(body?.props.children).map(cellsOf);
  // With two columns it's clear what the second one is about, and a number fits next to its name.
  const isPair = titles.length === 2;
  const row = isPair && isEnd(titles[1]) ? "flex items-baseline justify-between gap-6" : "block";
  return (
    // Browsers forget the roles of a table that is laid out in another way.
    // biome-ignore-start lint/a11y/noRedundantRoles: see above
    <table role="table" className="mt-5 block w-full border-collapse text-pretty text-15 sm:table">
      <thead role="rowgroup" className="sr-only sm:not-sr-only sm:table-header-group">
        <tr role="row">
          {titles.map((title, column) => (
            <th
              // biome-ignore lint/suspicious/noArrayIndexKey: the columns of a text never move
              key={column}
              role="columnheader"
              scope="col"
              className={`border-line-strong border-b pr-6 pb-2 align-bottom font-normal text-13 text-muted last:pr-0 ${isEnd(title) ? "text-right" : "text-left"}`}
            >
              {title.children}
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup" className="block sm:table-row-group">
        {rows.map(([name, ...cells], index) => (
          <tr
            // biome-ignore lint/suspicious/noArrayIndexKey: neither do its rows
            key={index}
            role="row"
            className={`${row} border-line border-b py-3 first:border-t sm:table-row sm:first:border-t-0`}
          >
            <th
              role="rowheader"
              scope="row"
              className={`block text-left font-medium text-17 sm:table-cell sm:py-3 sm:pr-6 sm:align-baseline sm:font-normal sm:text-15 sm:[&_code]:whitespace-nowrap ${isPair ? "sm:w-52" : ""} ${isValidElement(name?.children) ? LINK_ALONE : ""}`}
            >
              {name?.children}
            </th>
            {cells.map((cell, column) => (
              <td
                // biome-ignore lint/suspicious/noArrayIndexKey: see above
                key={column}
                role="cell"
                className={`gap-6 pt-1 align-baseline sm:table-cell sm:py-3 sm:pr-6 sm:last:pr-0 ${lookOf(cell)} ${isEnd(cell) ? "sm:text-right" : ""}`}
              >
                {!isPair && (
                  <span aria-hidden="true" className="block shrink-0 text-13 text-muted sm:hidden">
                    {titles[column + 1]?.children}
                  </span>
                )}
                <span className="min-w-0">{cell.children}</span>
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
    // biome-ignore-end lint/a11y/noRedundantRoles: see above
  );
}
