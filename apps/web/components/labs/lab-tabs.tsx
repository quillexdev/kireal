"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const LABS = [
  { text: "Curve lab", href: "/lab/curve" },
  { text: "Vesting lab", href: "/lab/vesting" },
  { text: "Math explorer", href: "/lab/math" },
] as const;

/** The way between the three labs, above each of them. */
export function LabTabs() {
  const path = usePathname();
  return (
    <nav aria-label="Labs" className="border-line border-b">
      <ul className="sheet flex gap-x-6 text-15 sm:gap-x-8">
        {LABS.map(({ text, href }) => (
          <li key={href}>
            <Link
              href={href}
              aria-current={path === href ? "page" : undefined}
              className="-mb-px flex min-h-12 items-center border-transparent border-b-2 text-muted hover:text-ink aria-[current]:border-ink aria-[current]:text-ink"
            >
              {text}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
