import Link from "next/link";
import { type ButtonHTMLAttributes, type ComponentProps, type ReactNode, useId } from "react";

type Variant = "primary" | "secondary" | "quiet";
const LOOKS: Record<Variant, string> = {
  primary: "bg-streak text-on-streak border border-streak px-5 hover:bg-ink hover:border-ink hover:text-bg",
  secondary: "border border-line-strong bg-surface px-5 text-ink hover:border-ink",
  quiet: "text-streak underline decoration-1 underline-offset-4 hover:decoration-2",
};
const BASE =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-control text-15 font-medium transition-colors duration-150";
const OFF =
  "aria-disabled:border-line aria-disabled:bg-transparent aria-disabled:text-muted aria-disabled:no-underline";

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "disabled"> {
  readonly variant?: Variant;
  /** Something is already happening. The button's words say what. */
  readonly busy?: boolean;
  /** Why it can't be used now. It stays reachable with the keyboard, and the reason stands below it. */
  readonly reason?: string | null | undefined;
}

export function Button({
  variant = "secondary",
  busy = false,
  reason,
  className = "",
  children,
  onClick,
  ...rest
}: ButtonProps) {
  const id = useId();
  const off = busy || Boolean(reason);
  const button = (
    <button
      type="button"
      {...rest}
      aria-disabled={off || undefined}
      aria-busy={busy || undefined}
      aria-describedby={reason ? id : rest["aria-describedby"]}
      onClick={off ? (event) => event.preventDefault() : onClick}
      className={`relative overflow-hidden ${BASE} ${LOOKS[variant]} ${reason ? OFF : ""} ${className}`}
    >
      {children}
      {busy && <span aria-hidden="true" className="working absolute bottom-0 left-0 h-0.5 w-1/4 bg-current" />}
    </button>
  );
  if (!reason) return button;
  return (
    <span className="inline-flex max-w-full flex-col items-start gap-1.5">
      {button}
      <span id={id} className="text-13 text-muted">
        {reason}
      </span>
    </span>
  );
}

/** Looks like a button, but leads somewhere. */
export function ButtonLink<Route extends string>({
  variant = "secondary",
  className = "",
  children,
  ...rest
}: ComponentProps<typeof Link<Route>> & { readonly variant?: Variant; readonly children: ReactNode }) {
  return (
    <Link {...rest} className={`${BASE} ${LOOKS[variant]} ${className}`}>
      {children}
    </Link>
  );
}
