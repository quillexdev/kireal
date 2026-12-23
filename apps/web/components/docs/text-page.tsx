import type { ReactNode } from "react";

/** A page that is mostly text, such as the terms. Each of its parts is a `Section`. */
export function TextPage({
  title,
  lead,
  children,
}: {
  readonly title: string;
  readonly lead: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="sheet pt-10 pb-12 sm:pt-18">
      <h1 className="text-42 tracking-[-0.025em] sm:text-64">{title}</h1>
      <p className="measure mt-5 mb-12 text-17 text-muted sm:mb-14 sm:text-22">{lead}</p>
      {children}
    </div>
  );
}

/** Paragraphs and lists. */
export function Prose({ children }: { readonly children: ReactNode }) {
  return (
    <div className="measure space-y-4 text-pretty proportional-nums [&_ul]:list-disc [&_ul]:space-y-2 [&_ul]:pl-5 [&_ul]:marker:text-line-strong">
      {children}
    </div>
  );
}

interface OutsideProps {
  readonly href: string;
  /** Nothing else stands next to it, so it's as high as a button. */
  readonly alone?: boolean;
  readonly children: ReactNode;
}
/** A link that leads to another site. */
export function Outside({ href, alone = false, children }: OutsideProps) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className={`link ${alone ? "-my-3 inline-flex min-h-11 items-center" : ""}`}
    >
      {children}
    </a>
  );
}
