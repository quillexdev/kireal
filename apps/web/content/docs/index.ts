/** Every page of the docs, in reading order. Each one is the file `<slug>.mdx` next to this one. */
export const DOCS = [
  { slug: "overview", title: "Overview", summary: "What Kireal measures, and how to read a report." },
  {
    slug: "exit-value",
    title: "What exit value means",
    summary: "Why a token can't be sold for its price times its supply.",
  },
  {
    slug: "how-a-sale-is-computed",
    title: "How a sale is computed",
    summary: "From a pool's state to an amount, step by step, with a worked example.",
  },
  {
    slug: "what-isnt-counted",
    title: "What isn't counted",
    summary: "Burned, pooled and locked tokens, and what a report leaves out.",
  },
  { slug: "hooked-pools", title: "Hooked pools", summary: "Why some pools are priced by Uniswap's quoter instead." },
  { slug: "locks", title: "Locks", summary: "How a lock works, and who can do what with it." },
  { slug: "launch-curves", title: "Launch curves", summary: "The formula behind the Curve lab." },
  {
    slug: "recompute",
    title: "Recompute a report yourself",
    summary: "Check a report in your browser or on your computer, and against the chain.",
  },
  { slug: "command-line", title: "Command line", summary: "Make, recompute and check reports from a terminal." },
  { slug: "api", title: "API", summary: "Every endpoint, its limits and its errors." },
  {
    slug: "contracts",
    title: "Contracts and addresses",
    summary: "Where Kireal's contracts are, and how to use them from a program.",
  },
  { slug: "faq", title: "FAQ", summary: "Short answers to common questions." },
] as const satisfies readonly { slug: string; title: string; summary: string }[];

export type DocSlug = (typeof DOCS)[number]["slug"];
/** The first page is /docs itself. */
export const docPath = (slug: string) => (slug === "overview" ? "/docs" : `/docs/${slug}`);
