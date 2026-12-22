"use client";

import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ComponentProps } from "react";

export const VERIFY = "/verify";
const isVerify = (href: string) => /^\/verify(?:[?#]|$)/.test(href);

/**
 * A link that also works on the way to and from /verify. That page has a looser content security policy, because people
 * read the chain through a node of their choice there. A policy belongs to a document, so the browser has to load a
 * new one on both ways.
 */
export function PageLink<T extends string>({ href, ...rest }: Omit<ComponentProps<"a">, "href"> & { href: Route<T> }) {
  const path = usePathname();
  return isVerify(path) || isVerify(href) ? <a href={href} {...rest} /> : <Link href={href} {...rest} />;
}
