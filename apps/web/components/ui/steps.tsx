import { CheckIcon, CrossIcon } from "./icons";

export interface StepLine {
  readonly text: string;
  readonly state: "waiting" | "running" | "done" | "failed";
}

/** What is happening, step by step. Changes are read aloud. */
export function StepProgress({ steps, label }: { readonly steps: readonly StepLine[]; readonly label: string }) {
  const running = steps.find(({ state }) => state === "running");
  return (
    <div>
      <p role="status" className="sr-only">
        {running?.text ?? ""}
      </p>
      <ol aria-label={label} className="flex flex-col gap-2 text-15">
        {steps.map(({ text, state }) => (
          <li key={text} className={`flex items-center gap-3 ${state === "waiting" ? "text-muted" : ""}`}>
            <span
              aria-hidden="true"
              className="relative flex size-5 shrink-0 items-center justify-center overflow-hidden"
            >
              {state === "done" && <CheckIcon className="text-ok" />}
              {state === "failed" && <CrossIcon className="text-danger" />}
              {state === "waiting" && <span className="h-px w-3 bg-line-strong" />}
              {state === "running" && (
                <span className="relative h-0.5 w-5 overflow-hidden bg-line">
                  <span className="working absolute inset-y-0 left-0 w-1/2 bg-streak" />
                </span>
              )}
            </span>
            <span>{text}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
