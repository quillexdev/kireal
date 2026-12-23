/** The ID of a heading, made from its words. Links point at it, and a test checks that they point at something. */
export const headingId = (words: string): string =>
  words
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
