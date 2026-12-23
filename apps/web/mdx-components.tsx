import type { MDXComponents } from "mdx/types";
import { type ComponentProps, isValidElement, type ReactNode } from "react";
import { headingId } from "@/components/docs/heading-id";
import { TextTable } from "@/components/docs/text-table";
import { PageLink } from "@/components/site/page-link";
import { CodeBlock } from "@/components/ui/code";
import { isProduction, site } from "@/lib/site";

/** The words of a part of a text, without how they look. */
function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return isValidElement<{ children?: ReactNode }>(node) ? textOf(node.props.children) : "";
}
/**
 * Links and code in a text write `$API`, `$RPC` and `$REPO` for the addresses that this site uses. The command line tool
 * knows Robinhood Chain by itself, so `$NETWORK` only says something on a test network.
 */
const filled = (text: string) =>
  text
    .replaceAll(" $NETWORK", isProduction ? "" : " --api $API")
    .replaceAll("$API", site.apiUrl)
    .replaceAll("$RPC", site.rpcUrl)
    .replaceAll("$REPO", site.repoUrl);

/** A heading that leads to itself, so that anyone can copy its address. */
function Heading({ as: Tag, look, children }: { as: "h2" | "h3"; look: string; children?: ReactNode }) {
  const id = headingId(textOf(children));
  return (
    <Tag id={id} className={`group relative ${look}`}>
      <a href={`#${id}`} className="inline-block decoration-1 underline-offset-4 hover:underline">
        <span
          aria-hidden="true"
          className="absolute -left-6 hidden text-muted opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 lg:inline"
        >
          #
        </span>
        {children}
      </a>
    </Tag>
  );
}

/** Formulas in words. Other than code they may wrap, so that a phone shows them whole. */
function Formulas({ children }: { children: string }) {
  return (
    <div className="mt-5 space-y-1 border-line-strong border-l-2 py-1 pl-5">
      {children
        .trim()
        .split("\n")
        .map((line) => (
          <p key={line} className="-indent-6 pl-6">
            {line}
          </p>
        ))}
    </div>
  );
}

/** The parts of a text (docs/09). The page itself gives the title, so a text starts with h2. */
const components: MDXComponents = {
  h2: ({ children }) => (
    <Heading as="h2" look="-mb-1 mt-10 text-22 sm:text-30 [&>a]:py-2">
      {children}
    </Heading>
  ),
  h3: ({ children }) => (
    <Heading as="h3" look="-mb-2 mt-6 text-17 font-semibold sm:text-22 sm:font-medium [&>a]:py-2.5">
      {children}
    </Heading>
  ),
  p: ({ children }) => <p className="measure mt-4">{children}</p>,
  ul: ({ children }) => (
    <ul className="measure mt-4 list-disc space-y-2 text-pretty pl-5 marker:text-line-strong">{children}</ul>
  ),
  ol: ({ children }) => (
    <ol className="measure mt-4 list-decimal space-y-2 text-pretty pl-6 marker:text-muted">{children}</ol>
  ),
  a: ({ href = "", children }: ComponentProps<"a">) => {
    // A plain link inside a page also moves the keyboard to where it leads.
    if (href.startsWith("#")) {
      return (
        <a href={href} className="link">
          {children}
        </a>
      );
    }
    return href.startsWith("/") ? (
      // The links of a text are checked by a test, because MDX doesn't know the routes.
      <PageLink href={href as "/"} className="link">
        {children}
      </PageLink>
    ) : (
      <a href={filled(href)} target="_blank" rel="noreferrer" className="link">
        {children}
      </a>
    );
  },
  strong: ({ children }) => <strong className="font-medium">{children}</strong>,
  // The browser slants the upright letters, and the last one leans over the space after it.
  em: ({ children }) => <em className="pr-[0.1em]">{children}</em>,
  code: ({ children }) => {
    const text = filled(textOf(children));
    // A short one stays in one piece, or a name with a hyphen would look like two words.
    const wrap = text.length > 24 ? "break-words" : "whitespace-nowrap";
    return <code className={`font-mono text-[0.9em] [font-variant-ligatures:none] ${wrap}`}>{text}</code>;
  },
  pre: ({ children }) => {
    const language = isValidElement<{ className?: string }>(children) ? children.props.className : undefined;
    if (language === "language-formula") return <Formulas>{textOf(children)}</Formulas>;
    return (
      <div className="mt-5">
        <CodeBlock what={language === "language-sh" ? "command" : "code"}>{filled(textOf(children))}</CodeBlock>
      </div>
    );
  },
  table: ({ children }) => <TextTable>{children}</TextTable>,
};

export function useMDXComponents(): MDXComponents {
  return components;
}
