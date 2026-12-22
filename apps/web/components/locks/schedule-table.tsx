"use client";

import { type ChangeEvent, type ClipboardEvent, memo, useCallback, useId, useRef } from "react";
import { Button } from "@/components/ui/button";
import { CrossIcon, PlusIcon } from "@/components/ui/icons";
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
}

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
const CELL =
  "h-11 w-full min-w-0 rounded-control border bg-surface px-2.5 text-15 focus:outline-2 focus:outline-offset-2 focus:outline-streak";

/** A few lines can be typed, and many can be pasted or loaded from a file. Times are in UTC. */
export function ScheduleTable({ rows, onChange, problems, who, withTransferable }: ScheduleTableProps) {
  const file = useRef<HTMLInputElement>(null);
  const latest = useRef(rows);
  latest.current = rows;
  const fields: readonly FieldName[] = withTransferable
    ? ["who", "amount", "start", "cliff", "end", "transferable"]
    : ["who", "amount", "start", "cliff", "end"];

  const change = useCallback(
    (index: number, field: FieldName, value: string) =>
      onChange(latest.current.map((row, i) => (i === index ? { ...row, [field]: value } : row))),
    [onChange],
  );
  const remove = useCallback(
    (index: number) => {
      const left = latest.current.filter((_, i) => i !== index);
      onChange(left.length > 0 ? left : [EMPTY_ROW]);
    },
    [onChange],
  );
  /** Lines take the place of the one they were pasted into, if it's still empty. */
  const paste = useCallback(
    (index: number, event: ClipboardEvent) => {
      const text = event.clipboardData.getData("text/plain");
      if (!/[\n\t]/.test(text.trim()) && text.split(/[,;]/).length < 4) return;
      event.preventDefault();
      const before = latest.current.slice(0, isBlank(latest.current[index] ?? EMPTY_ROW) ? index : index + 1);
      const after = latest.current.slice(index + 1).filter((row) => !isBlank(row));
      onChange([...before, ...readRows(text), ...after]);
    },
    [onChange],
  );
  const load = async ({ target }: ChangeEvent<HTMLInputElement>) => {
    const [chosen] = target.files ?? [];
    target.value = "";
    if (!chosen) return;
    const loaded = readRows(await chosen.text());
    if (loaded.length > 0) onChange([...latest.current.filter((row) => !isBlank(row)), ...loaded]);
  };

  const columns = withTransferable
    ? "lg:grid-cols-[1.5rem_minmax(0,2.2fr)_repeat(4,minmax(0,1.3fr))_5.5rem_2.75rem]"
    : "lg:grid-cols-[1.5rem_minmax(0,1.6fr)_repeat(4,minmax(0,1.3fr))_2.75rem]";
  return (
    <div>
      <div aria-hidden="true" className={`hidden gap-x-2 pb-1.5 text-13 text-muted lg:grid ${columns}`}>
        <span />
        {fields.map((field) => (
          <span key={field}>{field === "who" ? who : TITLES[field]}</span>
        ))}
      </div>
      <ol className="border-line border-t lg:border-t-0">
        {rows.map((row, index) => (
          <Line
            // biome-ignore lint/suspicious/noArrayIndexKey: a line is what stands at its place
            key={index}
            index={index}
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
      <div className="mt-4 flex flex-wrap gap-3">
        <Button onClick={() => onChange([...rows, EMPTY_ROW])}>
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
          <Button variant="quiet" onClick={() => onChange([EMPTY_ROW])}>
            Clear
          </Button>
        )}
      </div>
    </div>
  );
}

interface LineProps {
  readonly index: number;
  readonly row: Row;
  readonly fields: readonly FieldName[];
  readonly who: string;
  readonly columns: string;
  readonly problem: string | null;
  readonly onChange: (index: number, field: FieldName, value: string) => void;
  readonly onRemove: (index: number) => void;
  readonly onPaste: (index: number, event: ClipboardEvent) => void;
}

const Line = memo(function Line({ index, row, fields, who, columns, problem, onChange, onRemove, onPaste }: LineProps) {
  const id = useId();
  const n = index + 1;
  const border = problem ? "border-danger" : "border-line-strong";
  return (
    <li className="border-line border-b py-3 lg:border-b-0 lg:py-1">
      <div className={`grid grid-cols-2 items-end gap-x-2 gap-y-2 lg:items-center ${columns}`}>
        <span className="flex min-h-11 items-center text-13 text-muted lg:min-h-0">
          <span className="lg:hidden">Line&nbsp;</span>
          {n}
        </span>
        {/* On a phone it stands next to the number of the line. */}
        <button
          type="button"
          onClick={() => onRemove(index)}
          aria-label={`Remove line ${n}`}
          className="flex size-11 items-center justify-center justify-self-end text-muted hover:text-ink lg:order-last"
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
            <div key={field} className={field === "who" ? "col-span-2 min-w-0 lg:col-span-1" : "min-w-0"}>
              <label htmlFor={`${id}-${field}`} className="mb-1 block text-13 text-muted lg:sr-only">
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
                  className={`${CELL} ${border}`}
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
                  onChange={(event) => onChange(index, field, event.target.value)}
                  onPaste={(event) => onPaste(index, event)}
                  className={`${CELL} ${border} ${field === "who" && who === "Beneficiary" ? "font-mono text-13" : ""}`}
                />
              )}
            </div>
          );
        })}
      </div>
      {problem && (
        <p id={`${id}-problem`} className="mt-1.5 text-13 text-danger lg:pl-8">
          Line {n}: {problem}
        </p>
      )}
    </li>
  );
});
