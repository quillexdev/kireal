export type Variant = "primary" | "secondary" | "quiet";
const LOOKS: Record<Variant, string> = {
  primary: "bg-streak text-on-streak border border-streak px-5 hover:bg-ink hover:border-ink hover:text-bg",
  secondary: "border border-line-strong bg-surface px-5 text-ink hover:border-ink",
  quiet: "text-streak underline decoration-1 underline-offset-4 hover:decoration-2",
};

/** How buttons look. The page for broken pages only takes this, because it's part of every other page too. */
export const lookOf = (variant: Variant) =>
  `inline-flex min-h-11 items-center justify-center gap-2 rounded-control text-15 font-medium transition-colors duration-150 ${LOOKS[variant]}`;
