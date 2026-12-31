import type { ReactNode } from "react";

interface CheckboxProps {
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly children: ReactNode;
}

export function Checkbox({ checked, onChange, children }: CheckboxProps) {
  return (
    <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2">
      <input
        type="checkbox"
        // Without this, the back button brings an old tick back, and the page doesn't know about it.
        autoComplete="off"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="mt-0.5 size-6 shrink-0 cursor-pointer appearance-none rounded-control border border-line-strong bg-surface checked:border-ink checked:bg-ink checked:[background-image:var(--check)] checked:bg-center checked:bg-no-repeat"
      />
      <span className="measure text-pretty">{children}</span>
    </label>
  );
}
