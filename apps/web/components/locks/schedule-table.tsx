"use client";

import { type ChangeEvent, type ClipboardEvent, memo, useCallback, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";
import { CrossIcon, PlusIcon } from "@/components/ui/icons";
import { countText, plural } from "@/lib/format";
import { typedNumber } from "@/lib/parse";
import { EMPTY_ROW, isBlank, type Row, readRows } from "@/lib/schedules";

type FieldName = keyof Row;
interface ScheduleTableProps {
  readonly rows: readonly Row[];
  readonly onChange: (rows: readonly Row[]) => void;
  /** What is wrong with a line, by its index. */
  readonly problems: ReadonlyMap<number, string>;
  /** What the first column is about: an address for a lock, or any name in the Vesting lab. */
  readonly who: "Beneficiary" | "Name";
  readonly withTransferable: boolean;
  /** The number of the first line, if some lines before it are done. */
  readonly firstLine?: number;
}

const FIELDS: readonly FieldName[] = ["who", "amount", "start", "cliff", "end"];
const ALL_FIELDS: readonly FieldName[] = [...FIELDS, "transferable"];
const TITLES: Record<FieldName, string> = {
  who: "",
  amount: "Amount",
  start: "Start",
  cliff: "Cliff",
  end: "End",
  transferable: "Transferable",
};
const EXAMPLES: Record<FieldName, string> = {
  who: "",
  amount: "250000",
  start: "2027-01-31",
  cliff: "2027-07-31",
  end: "2029-01-31",
  transferable: "",
};
/** From this length on, the problems of a table don't fit on a screen together. */
const LONG = 10;
const MAX_NAMED = 12;
/** More lines than this make a browser slow, and nobody checks them one by one. */
const MAX_LINES = 1_000;
// On a touch screen all fields have larger letters, because an iPhone would zoom in otherwise. The wide table has no room
// for them, and no phone is that wide.
const TEXT = "text-15 xl:text-15!";
const ADDRESS = "font-mono text-13 xl:text-13!";
const CELL =
  "h-11 w-full min-w-0 rounded-control border bg-surface px-2 focus:outline-2 focus:outline-offset-2 focus:outline-streak";

/** A few lines can be typed, and many can be pasted or loaded from a file. Times are in UTC. */
export function ScheduleTable({ rows, onChange, problems, who, withTransferable, firstLine = 1 }: ScheduleTableProps) {
  const id = useId();
  const file = useRef<HTMLInputElement>(null);
  // Lines are only drawn again if their functions stay the same.
  const latest = useRef({ rows, onChange });
  latest.current = { rows, onChange };
  /** Why lines from a file or the clipboard aren't in the table. */
  const [trouble, setTrouble] = useState<string | null>(null);
  const fields = withTransferable ? ALL_FIELDS : FIELDS;

  const focus = (index: number) => {
    const field = document.getElementById(`${id}-${index}-who`);
    field?.focus({ preventScroll: true });
    field?.scrollIntoView({ block: "center" });
  };
  const change = useCallback((index: number, field: FieldName, value: string) => {
    const { rows, onChange } = latest.current;
    onChange(rows.map((row, i) => (i === index ? { ...row, [field]: value } : row)));
  }, []);
  const remove = useCallback(
    (index: number) => {
      const { rows, onChange } = latest.current;
      const left = rows.filter((_, i) => i !== index);
      flushSync(() => onChange(left.length > 0 ? left : [EMPTY_ROW]));
      // The button that was just used is gone if this was the last line.
      if (index === left.length) document.getElementById(`${id}-${index - 1}-remove`)?.focus();
    },
    [id],
  );
  const add = useCallback((next: readonly Row[]) => {
    const isTooLong = next.length > MAX_LINES;
    if (!isTooLong) latest.current.onChange(next);
    setTrouble(
      isTooLong ? `That makes ${countText(next.length)} lines. The table takes up to ${countText(MAX_LINES)}.` : null,
    );
  }, []);
  /** Lines take the place of the one they were pasted into, if it's still empty. Says whether there were any. */
  const paste = useCallback(
    (index: number, event: ClipboardEvent) => {
      const text = event.clipboardData.getData("text/plain");
      if (!/[\n\t]/.test(text.trim()) && text.split(/[,;]/).length < 4) return false;
      event.preventDefault();
      const { rows } = latest.current;
      const before = rows.slice(0, isBlank(rows[index] ?? EMPTY_ROW) ? index : index + 1);
      const after = rows.slice(index + 1).filter((row) => !isBlank(row));
      add([...before, ...readRows(text), ...after]);
      return true;
    },
    [add],
  );
  const load = async ({ target }: ChangeEvent<HTMLInputElement>) => {
    const [chosen] = target.files ?? [];
    target.value = "";
    if (!chosen) return;
    const text = await chosen.text().catch(() => null);
    if (text === null) return setTrouble("This file can't be read.");
    // Spreadsheets in their own format are full of these, and text never is.
    if (text.includes("\0")) return setTrouble("This isn't a CSV file. Save your spreadsheet as CSV first.");
    const loaded = readRows(text);
    if (loaded.length === 0) return setTrouble("There are no lines in this file.");
    add([...latest.current.rows.filter((row) => !isBlank(row)), ...loaded]);
  };

  // Wide enough for a whole address, and for a date with its time.
  const columns = withTransferable
    ? "md:grid-cols-[minmax(0,1fr)_repeat(3,minmax(10rem,1fr))_5rem] xl:grid-cols-[1.5rem_22.25rem_minmax(0,1fr)_repeat(3,9.25rem)_5rem_2.75rem]"
    : "md:grid-cols-4 xl:grid-cols-[1.5rem_minmax(0,1.6fr)_repeat(4,minmax(0,1.3fr))_2.75rem]";
  return (
    <div>
      <div aria-hidden="true" className={`hidden gap-x-2 pb-1.5 text-13 text-muted xl:grid ${columns}`}>
        <span />
        {fields.map((field) => (
          <span key={field}>{field === "who" ? who : TITLES[field]}</span>
        ))}
      </div>
      <ol className="border-line border-t xl:border-t-0">
        {rows.map((row, index) => (
          <Line
            // biome-ignore lint/suspicious/noArrayIndexKey: a line is what stands at its place
            key={index}
            id={`${id}-${index}`}
            index={index}
            n={firstLine + index}
            row={row}
            fields={fields}
            who={who}
            columns={columns}
            problem={problems.get(index) ?? null}
            onChange={change}
            onRemove={remove}
            onPaste={paste}
          />
        ))}
      </ol>
      {rows.length > LONG && problems.size > 0 && (
        <div className="mt-4 text-15">
          <p role="status" className="text-danger">
            {plural(problems.size, "line needs", "lines need")} a change.
          </p>
          <ul aria-label="Lines that need a change" className="flex flex-wrap gap-x-4">
            {[...problems.keys()].slice(0, MAX_NAMED).map((index) => (
              <li key={index}>
                <Button variant="quiet" className="min-w-11" onClick={() => focus(index)}>
                  Line {firstLine + index}
                </Button>
              </li>
            ))}
            {problems.size > MAX_NAMED && (
              <li className="flex min-h-11 items-center text-muted">and {countText(problems.size - MAX_NAMED)} more</li>
            )}
          </ul>
        </div>
      )}
      <div className="mt-4 flex flex-wrap gap-3">
        <Button
          onClick={() => {
            // The new line has to be there before it can have the focus.
            flushSync(() => onChange([...rows, EMPTY_ROW]));
            focus(rows.length);
          }}
        >
          <PlusIcon />
          Add a line
        </Button>
        <Button onClick={() => file.current?.click()}>Load a CSV file</Button>
        <input
          ref={file}
          type="file"
          accept=".csv,.tsv,.txt,text/csv,text/plain"
          hidden
          onChange={(event) => void load(event)}
        />
        {rows.some((row) => !isBlank(row)) && (
          <Button
            variant="quiet"
            className="min-w-11"
            onClick={() => {
              flushSync(() => onChange([EMPTY_ROW]));
              setTrouble(null);
              focus(0);
            }}
          >
            Clear
          </Button>
        )}
      </div>
      {trouble && (
        <p role="alert" className="mt-3 text-15 text-danger">
          {trouble}
        </p>
      )}
    </div>
  );
}

interface LineProps {
  readonly id: string;
  readonly index: number;
  /** The number of the line, as people count. */
  readonly n: number;
  readonly row: Row;
  readonly fields: readonly FieldName[];
  readonly who: string;
  readonly columns: string;
  readonly problem: string | null;
  readonly onChange: (index: number, field: FieldName, value: string) => void;
  readonly onRemove: (index: number) => void;
  readonly onPaste: (index: number, event: ClipboardEvent) => boolean;
}

const Line = memo(function Line(props: LineProps) {
  const { id, index, n, row, fields, who, columns, onChange, onRemove, onPaste } = props;
  // Nothing is wrong yet with a line that somebody is still filling in for the first time.
  const [isFresh, setFresh] = useState(false);
  const problem = isFresh ? null : props.problem;
  const border = problem ? "border-danger" : "border-line-strong";
  return (
    <li
      onFocus={() => isBlank(row) && setFresh(true)}
      onBlur={(event) => !event.currentTarget.contains(event.relatedTarget) && setFresh(false)}
      className="border-line border-b py-3 xl:border-b-0 xl:py-1"
    >
      <div className={`grid grid-cols-2 items-end gap-x-2 gap-y-2 xl:items-center ${columns}`}>
        <span className="flex min-h-11 items-center text-13 text-muted xl:min-h-0 md:max-xl:col-span-2">
          <span className="xl:hidden">Line&nbsp;</span>
          {n}
        </span>
        {/* On a phone it stands next to the number of the line. */}
        <button
          type="button"
          id={`${id}-remove`}
          onClick={() => onRemove(index)}
          aria-label={`Remove line ${n}`}
          className="flex size-11 items-center justify-center justify-self-end text-muted hover:text-ink md:max-xl:-col-end-1 xl:order-last"
        >
          <CrossIcon />
        </button>
        {fields.map((field) => {
          const title = field === "who" ? who : TITLES[field];
          const shared = {
            id: `${id}-${field}`,
            "aria-label": `Line ${n}, ${title.toLowerCase()}`,
            "aria-invalid": problem ? true : undefined,
            "aria-describedby": problem ? `${id}-problem` : undefined,
          };
          return (
            <div key={field} className={field === "who" ? "col-span-full min-w-0 xl:col-span-1" : "min-w-0"}>
              <label htmlFor={`${id}-${field}`} className="mb-1 block text-13 text-muted xl:sr-only">
                {title}
              </label>
              {field === "transferable" ? (
                <select
                  {...shared}
                  value={
                    /^(|n|no|false|0)$/i.test(row.transferable.trim())
                      ? "no"
                      : /^(y|yes|true|1)$/i.test(row.transferable.trim())
                        ? "yes"
                        : row.transferable
                  }
                  onChange={(event) => onChange(index, field, event.target.value)}
                  className={`${CELL} ${border} ${TEXT}`}
                >
                  <option value="no">No</option>
                  <option value="yes">Yes</option>
                  {!/^(|y|n|yes|no|true|false|1|0)$/i.test(row.transferable.trim()) && (
                    <option value={row.transferable}>{row.transferable}</option>
                  )}
                </select>
              ) : (
                <input
                  {...shared}
                  type="text"
                  inputMode={field === "amount" ? "decimal" : undefined}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={field === "who" ? (who === "Name" ? "Team" : "0x…") : EXAMPLES[field]}
                  value={row[field]}
                  onChange={(event) =>
                    onChange(index, field, field === "amount" ? typedNumber(event) : event.target.value)
                  }
                  onPaste={(event) => onPaste(index, event) && setFresh(false)}
                  className={`${CELL} ${border} ${field === "who" && who === "Beneficiary" ? ADDRESS : TEXT}`}
                />
              )}
            </div>
          );
        })}
      </div>
      {problem && (
        <p id={`${id}-problem`} className="mt-1.5 text-13 text-danger xl:pl-8">
          Line {n}: {problem}
        </p>
      )}
    </li>
  );
});
