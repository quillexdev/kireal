"use client";

import { type FormEvent, useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { VERIFY } from "@/components/site/page-link";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { readReport } from "@/lib/inputs";

interface VerifyFormProps {
  /** What the page is about now. The field shows it until somebody types something else. */
  readonly given: string;
  readonly problem: string | null;
  readonly fileProblem: string | null;
  /** Whether nothing else on the page is more important. */
  readonly isMain: boolean;
  readonly isReading: boolean;
  readonly onAsk: (hash: string) => void;
  readonly onChoose: (files: readonly File[]) => void;
}

/** Takes a report's link, its hash, or its snapshot file. */
export function VerifyForm(props: VerifyFormProps) {
  const { given, problem, fileProblem, isMain, isReading, onAsk, onChoose } = props;
  const id = useId();
  const file = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState<{ readonly text: string; readonly problem: string | null } | null>(null);
  // Back leads to another report, and then nobody wants to see what was typed after it.
  const [shown, setShown] = useState(given);
  if (shown !== given) {
    setShown(given);
    setTyped(null);
  }
  const choose = (files: readonly File[]) => {
    setTyped(null);
    onChoose(files);
  };
  const isOver = useDrop(choose);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const { value, problem = null } = readReport(typed?.text ?? given);
    setTyped(value ? null : { text: typed?.text ?? given, problem });
    if (value) onAsk(value);
    else event.currentTarget.querySelector("input")?.focus();
  };
  return (
    <div className="flex flex-col gap-x-6 gap-y-4 lg:flex-row lg:items-start">
      {/* The page also works if somebody is faster than its scripts. */}
      <form
        action={VERIFY}
        onSubmit={submit}
        className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start lg:w-[46rem]"
      >
        <Field
          label="Report link or hash"
          name="report"
          mono
          value={typed?.text ?? given}
          onChange={(event) => setTyped({ text: event.target.value, problem: null })}
          error={typed ? typed.problem : problem}
          placeholder="0x…"
          autoCapitalize="none"
          enterKeyHint="go"
          className="min-w-0 flex-1"
        />
        <Button type="submit" variant={isMain ? "primary" : "secondary"} className="sm:mt-7">
          Check the report
        </Button>
      </form>
      <div className="lg:mt-7">
        <Button
          busy={isReading}
          onClick={() => file.current?.click()}
          aria-describedby={`${id}-file`}
          className="w-full sm:w-auto"
        >
          Choose a snapshot file
        </Button>
        <input
          ref={file}
          type="file"
          hidden
          onChange={({ target }) => {
            choose([...(target.files ?? [])]);
            // Otherwise nothing happens when somebody chooses the same file again.
            target.value = "";
          }}
        />
        <p
          id={`${id}-file`}
          role="status"
          className={`mt-1.5 max-w-[40ch] text-13 ${fileProblem ? "text-danger" : "text-muted"}`}
        >
          {fileProblem ?? "Or drop it anywhere on this page. It stays on your device."}
        </p>
      </div>
      {isOver && (
        <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-50 bg-bg p-3">
          <p className="flex size-full items-center justify-center border-2 border-streak border-dashed p-6 text-center text-30">
            Drop the snapshot file here
          </p>
        </div>
      )}
    </div>
  );
}

/** Takes files that are dropped anywhere on the page, and says whether one is above it right now. */
function useDrop(onDrop: (files: readonly File[]) => void): boolean {
  const [isOver, setOver] = useState(false);
  const take = useEffectEvent(onDrop);
  useEffect(() => {
    const over = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      // Without this, the browser would leave the page and open the file.
      event.preventDefault();
      setOver(true);
    };
    // It also happens between two elements of the page, and then it's about to be over the next one.
    const leave = (event: DragEvent) => event.relatedTarget === null && setOver(false);
    const drop = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      setOver(false);
      take([...event.dataTransfer.files]);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, []);
  return isOver;
}
