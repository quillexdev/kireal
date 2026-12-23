import Link from "next/link";
import { type ButtonHTMLAttributes, type ComponentProps, type ReactNode, useId } from "react";
import { lookOf, type Variant } from "./look";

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
      className={`relative overflow-hidden ${lookOf(variant)} ${reason ? OFF : ""} ${className}`}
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
    <Link {...rest} className={`${lookOf(variant)} ${className}`}>
      {children}
    </Link>
  );
}
