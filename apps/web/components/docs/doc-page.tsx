import type { Metadata, Route } from "next";
import type { ComponentType } from "react";
import { PageLink } from "@/components/site/page-link";
import { DownIcon } from "@/components/ui/icons";
import { DOCS, type DocSlug, docPath } from "@/content/docs";

const indexOf = (slug: DocSlug) => DOCS.findIndex((doc) => doc.slug === slug);
// Routes with a variable part have no type of their own here.
const routeOf = (slug: DocSlug) => docPath(slug) as Route;

export function docMetadata(slug: DocSlug): Metadata {
  const { title, summary } = DOCS[indexOf(slug)] ?? DOCS[0];
  return { title: `${title} · Docs`, description: summary, alternates: { canonical: docPath(slug) } };
}

/** One page of the docs, between the list of all pages and the way to the next one. */
export async function DocPage({ slug }: { readonly slug: DocSlug }) {
  const { default: Text }: { default: ComponentType } = await import(`@/content/docs/${slug}.mdx`);
  const index = indexOf(slug);
  const { title, summary } = DOCS[index] ?? DOCS[0];
  return (
    <div className="sheet grid grid-cols-1 gap-x-12 pt-4 pb-12 lg:grid-cols-[15rem_minmax(0,1fr)] lg:pt-12 lg:pb-18">
      {/* The key closes the list after a page was picked from it. */}
      <details key={slug} className="group border-line border-b lg:hidden">
        <summary className="flex min-h-11 list-none items-center justify-between gap-4 text-15 [&::-webkit-details-marker]:hidden">
          <span>
            <span className="text-muted">Docs: </span>
            {title}
          </span>
          <DownIcon className="shrink-0 text-muted group-open:rotate-180" />
        </summary>
        <div className="pt-1 pb-4">
          <PageList current={slug} />
        </div>
      </details>
      <div className="hidden lg:block">
        <div className="-m-1 sticky top-6 max-h-[calc(100dvh-3rem)] overflow-y-auto p-1">
          <PageList current={slug} />
        </div>
      </div>
      {/* Digits of one width are for numbers below each other. In a sentence they'd look squeezed. */}
      <article className="min-w-0 max-w-[45rem] pt-8 proportional-nums lg:pt-0 [&_table]:tabular-nums">
        <h1 className="text-30 tracking-[-0.015em] sm:text-42">{title}</h1>
        <p className="measure mt-3 mb-8 text-17 text-muted sm:text-22">{summary}</p>
        <Text />
        <Neighbors index={index} />
      </article>
    </div>
  );
}

function PageList({ current }: { readonly current: DocSlug }) {
  return (
    <nav aria-label="Docs">
      <ul className="border-line border-l text-15">
        {DOCS.map(({ slug, title }) => (
          <li key={slug}>
            <PageLink
              href={routeOf(slug)}
              aria-current={slug === current ? "page" : undefined}
              className="-ml-px flex min-h-11 items-center border-transparent border-l-2 pl-4 text-muted hover:text-ink aria-[current]:border-ink aria-[current]:text-ink"
            >
              {title}
            </PageLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function Neighbors({ index }: { readonly index: number }) {
  const sides = [
    { doc: DOCS[index - 1], word: "Previous", rel: "prev", place: "" },
    { doc: DOCS[index + 1], word: "Next", rel: "next", place: "sm:col-start-2 sm:items-end sm:text-right" },
  ];
  return (
    <nav aria-label="Previous and next page" className="mt-18 grid gap-4 border-line border-t pt-4 sm:grid-cols-2">
      {sides.map(
        ({ doc, word, rel, place }) =>
          doc && (
            <PageLink key={rel} href={routeOf(doc.slug)} rel={rel} className={`group flex flex-col py-2 ${place}`}>
              <span className="text-13 text-muted">{word}</span>
              <span className="text-22 text-streak underline decoration-1 underline-offset-4 group-hover:decoration-2">
                {doc.title}
              </span>
            </PageLink>
          ),
      )}
    </nav>
  );
}
