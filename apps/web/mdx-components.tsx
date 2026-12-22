import type { MDXComponents } from "mdx/types";
import type { ComponentProps, ReactNode } from "react";
import { PageLink } from "@/components/site/page-link";
import { CodeBlock } from "@/components/ui/code";

/** The ID of a heading, so that other pages can point at it. */
function idOf(children: ReactNode): string | undefined {
  if (typeof children !== "string") return undefined;
  return children
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}
/** The text of a code block, which MDX puts into a code element of its own. */
function textOf(node: ReactNode): string {
  if (typeof node === "string") return node;
  if (typeof node === "object" && node !== null && "props" in node)
    return textOf((node.props as { children?: ReactNode }).children);
  return "";
}

const components: MDXComponents = {
  h1: ({ children }) => <h1 className="text-30 tracking-[-0.015em] sm:text-42">{children}</h1>,
  h2: ({ children }) => (
    <h2 id={idOf(children)} className="mt-12 text-22 sm:text-30">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 id={idOf(children)} className="mt-8 text-22">
      {children}
    </h3>
  ),
  p: ({ children }) => <p className="mt-4">{children}</p>,
  ul: ({ children }) => <ul className="mt-4 list-disc space-y-2 pl-5 marker:text-line-strong">{children}</ul>,
  ol: ({ children }) => <ol className="mt-4 list-decimal space-y-2 pl-6 marker:text-muted">{children}</ol>,
  a: ({ href = "", children }: ComponentProps<"a">) =>
    href.startsWith("/") || href.startsWith("#") ? (
      // The links of a text are checked by a test, because MDX doesn't know the routes.
      <PageLink href={href as "/"} className="link">
        {children}
      </PageLink>
    ) : (
      <a href={href} target="_blank" rel="noreferrer" className="link">
        {children}
      </a>
    ),
  strong: ({ children }) => <strong className="font-medium">{children}</strong>,
  hr: () => <hr className="mt-12 border-line" />,
  blockquote: ({ children }) => (
    <blockquote className="mt-4 border-line-strong border-l-2 pl-5 text-muted">{children}</blockquote>
  ),
  code: ({ children }) => <code className="break-words font-mono text-[0.9em]">{children}</code>,
  pre: ({ children }) => (
    <div className="mt-5">
      <CodeBlock>{textOf(children)}</CodeBlock>
    </div>
  ),
  table: ({ children }) => (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: wide tables scroll, and the keyboard has to reach them
    <section aria-label="Table" tabIndex={0} className="mt-5 overflow-x-auto">
      <table className="w-full border-collapse text-15">{children}</table>
    </section>
  ),
  th: ({ children }) => (
    <th className="border-line-strong border-b py-2 pr-6 text-left align-bottom font-normal text-13 text-muted last:pr-0">
      {children}
    </th>
  ),
  td: ({ children }) => <td className="border-line border-b py-2.5 pr-6 align-top last:pr-0">{children}</td>,
};

export function useMDXComponents(): MDXComponents {
  return components;
}
