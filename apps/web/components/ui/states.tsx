import type { ReactNode } from "react";
import { canRetry, errorText } from "@/lib/errors";
import { Button } from "./button";
import { WarningIcon } from "./icons";

/** Nothing is here yet, and that's fine. It says what to do about it. */
export function EmptyState({
  title,
  children,
  action,
}: {
  readonly title: string;
  readonly children?: ReactNode;
  readonly action?: ReactNode;
}) {
  return (
    <div className="border-line-strong border-l-2 py-2 pl-5">
      <p className="text-22">{title}</p>
      {children && <div className="measure mt-1 text-muted">{children}</div>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

/** Something didn't work. It says what, and offers to try again if that can help. */
export function ErrorState({
  error,
  onRetry,
  children,
}: {
  readonly error: unknown;
  readonly onRetry?: () => void;
  readonly children?: ReactNode;
}) {
  return (
    <div role="alert" className="border-danger border-l-2 py-2 pl-5">
      <p className="flex gap-3">
        <WarningIcon className="mt-1 shrink-0 text-danger" />
        <span className="measure">{errorText(error)}</span>
      </p>
      {children && <div className="measure mt-2 pl-8 text-15 text-muted">{children}</div>}
      {onRetry && canRetry(error) && (
        <div className="mt-4 pl-8">
          <Button onClick={onRetry}>Try again</Button>
        </div>
      )}
    </div>
  );
}

/** Holds the place of something that is loading, so that nothing jumps when it arrives. */
export function Skeleton({ className = "h-5 w-40" }: { readonly className?: string }) {
  return (
    <span aria-hidden="true" className={`relative block max-w-full overflow-hidden bg-line ${className}`}>
      <span className="working absolute inset-y-0 left-0 w-1/4 bg-bg opacity-60" />
    </span>
  );
}

/** A remark that people should read before they go on. */
export function Notice({
  tone = "warn",
  children,
}: {
  readonly tone?: "warn" | "danger" | "plain";
  readonly children: ReactNode;
}) {
  const looks = { warn: "border-warn", danger: "border-danger", plain: "border-line-strong" };
  return (
    <div className={`flex gap-3 border-l-2 py-1 pl-4 text-15 ${looks[tone]}`}>
      {tone !== "plain" && (
        <WarningIcon className={`mt-0.5 shrink-0 ${tone === "warn" ? "text-warn" : "text-danger"}`} />
      )}
      <div className="measure min-w-0 text-pretty">{children}</div>
    </div>
  );
}
