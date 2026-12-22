"use client";

import { Problem, type ProblemProps } from "@/components/site/problem";
import "./globals.css";

/** Stands in for the whole page when even its frame broke. */
export default function GlobalError(props: ProblemProps) {
  return (
    <html lang="en">
      <body>
        <title>Something went wrong · Kireal</title>
        <main>
          <Problem {...props} />
        </main>
      </body>
    </html>
  );
}
