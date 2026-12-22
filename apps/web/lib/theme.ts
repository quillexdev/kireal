export const THEME_COOKIE = "theme";
export type Theme = "light" | "dark";

/** What somebody chose. Null means that the system decides. */
export const themeFrom = (value: string | undefined): Theme | null =>
  value === "light" || value === "dark" ? value : null;
