"use client";

import { type ReactNode, useId } from "react";
import type { Choices } from "./math-functions";

interface NumberFieldProps {
  readonly label: string;
  /** The input as the contract names it. */
  readonly code: string;
  readonly hint?: ReactNode;
  readonly error?: string | null;
  readonly value: string;
  readonly isSigned: boolean;
  readonly onChange: (text: string) => void;
}

/** Both the text and its invisible copy have to break their lines at the same digits. */
const TEXT = "min-w-0 whitespace-pre-wrap break-all px-3 py-[0.6875rem] font-mono text-15 [grid-area:1/1]";

/** A field for a whole number with up to 78 digits. It grows with the number, so that all of it can be seen. */
export function NumberField({ label, code, hint, error, value, isSigned, onChange }: NumberFieldProps) {
  const id = useId();
  const notes = [`${id}-code`, hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ");
  return (
    <div>
      <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-3">
        <label htmlFor={id} className="font-medium text-15">
          {label}
        </label>
        <span id={`${id}-code`} className="font-mono text-13 text-muted">
          {code}
        </span>
      </div>
      <div
        className={`grid rounded-control border bg-surface focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-streak ${error ? "border-danger" : "border-line-strong"}`}
      >
        {/* This copy of the text gives the field its height. The space makes room for an empty line. */}
        <span aria-hidden="true" data-copy-of-field="" className={`invisible ${TEXT}`}>
          {value}{" "}
        </span>
        <textarea
          id={id}
          rows={1}
          value={value}
          placeholder="0"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          // The number keys of phones have no minus.
          inputMode={isSigned ? "text" : "numeric"}
          aria-invalid={error ? true : undefined}
          aria-describedby={notes}
          onChange={(event) => onChange(event.target.value.replace(/[\r\n]+/g, ""))}
          className={`w-full resize-none overflow-hidden bg-transparent outline-none ${TEXT}`}
        />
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

interface ChoiceFieldProps {
  readonly label: string;
  readonly code: string;
  readonly choices: Choices;
  /** "true", "false", or nothing yet. */
  readonly value: string;
  readonly onChange: (text: string) => void;
}

/** An input that is true or false, in words. Nothing is chosen at first. */
export function ChoiceField({ label, code, choices, value, onChange }: ChoiceFieldProps) {
  const id = useId();
  return (
    <fieldset aria-describedby={`${id}-code`} className="min-w-0">
      <legend className="sr-only">{label}</legend>
      <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-3">
        <span aria-hidden="true" className="font-medium text-15">
          {label}
        </span>
        <span id={`${id}-code`} className="font-mono text-13 text-muted">
          {code}
        </span>
      </div>
      <div className="flex flex-wrap border border-line-strong">
        {choices.map(([choice, meaning]) => (
          <label
            key={meaning}
            className="flex min-h-11 flex-1 cursor-pointer items-center justify-center px-3 py-2 text-center text-15 leading-snug hover:bg-surface has-checked:bg-ink has-checked:text-bg has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-streak"
          >
            <input
              type="radio"
              name={id}
              className="sr-only"
              checked={value === String(choice)}
              onChange={() => onChange(String(choice))}
            />
            {meaning}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
