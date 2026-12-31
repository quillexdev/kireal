export const THEME_COOKIE = "theme";
export type Theme = "light" | "dark";
/** The ground of a page, `--bg` in globals.css, for what a browser draws around the page. */
export const GROUND: Readonly<Record<Theme, string>> = { light: "#f1f3f6", dark: "#0e1117" };

/** What somebody chose. Null means that the system decides. */
export const themeFrom = (value: string | undefined): Theme | null =>
  value === "light" || value === "dark" ? value : null;
