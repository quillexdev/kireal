"use client";

import { useState } from "react";
import { THEME_COOKIE, type Theme } from "@/lib/theme";

const CHOICES = [
  { text: "System", theme: null },
  { text: "Light", theme: "light" },
  { text: "Dark", theme: "dark" },
] as const;

export function ThemeChoice({ initial }: { readonly initial: Theme | null }) {
  const [chosen, setChosen] = useState<Theme | null>(initial);
  const choose = (theme: Theme | null) => {
    setChosen(theme);
    if (theme) document.documentElement.dataset.theme = theme;
    else delete document.documentElement.dataset.theme;
    // The server reads it, so a page arrives in the right colors.
    // biome-ignore lint/suspicious/noDocumentCookie: the Cookie Store API isn't in every browser yet
    document.cookie = `${THEME_COOKIE}=${theme ?? ""}; path=/; max-age=${theme ? 31_536_000 : 0}; samesite=lax; secure`;
  };
  return (
    <fieldset className="flex items-center">
      <legend className="sr-only">Theme</legend>
      {CHOICES.map(({ text, theme }) => (
        <label
          key={text}
          className="flex min-h-11 cursor-pointer items-center px-2.5 text-muted decoration-2 underline-offset-8 first-of-type:pl-0 hover:text-ink has-checked:text-ink has-checked:underline has-focus-visible:outline-2 has-focus-visible:outline-streak"
        >
          <input
            type="radio"
            name="theme"
            className="sr-only"
            checked={chosen === theme}
            onChange={() => choose(theme)}
          />
          {text}
        </label>
      ))}
    </fieldset>
  );
}
