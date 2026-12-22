import { type InputHTMLAttributes, type ReactNode, useId } from "react";

interface FieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "id"> {
  readonly label: string;
  /** Stands at the end of the field, such as the unit of an amount. */
  readonly unit?: ReactNode;
  readonly hint?: ReactNode;
  readonly error?: string | null | undefined;
  /** For addresses and hashes. */
  readonly mono?: boolean;
}

export function Field({ label, unit, hint, error, mono = false, className = "", ...input }: FieldProps) {
  const id = useId();
  const notes = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ");
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1.5 block font-medium text-15">
        {label}
      </label>
      <div
        className={`flex min-h-11 items-stretch rounded-control border bg-surface focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-streak ${error ? "border-danger" : "border-line-strong"}`}
      >
        <input
          autoComplete="off"
          spellCheck={false}
          {...input}
          id={id}
          aria-invalid={error ? true : undefined}
          aria-describedby={notes || undefined}
          className={`min-w-0 flex-1 bg-transparent px-3 outline-none ${mono ? "font-mono text-15" : ""}`}
        />
        {unit && <span className="flex max-w-[45%] items-center truncate pr-3 pl-1 text-15 text-muted">{unit}</span>}
      </div>
      {hint && (
        <p id={`${id}-hint`} className="mt-1.5 text-13 text-muted">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="mt-1.5 text-13 text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
