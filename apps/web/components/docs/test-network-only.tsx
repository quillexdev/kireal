import type { ReactNode } from "react";
import { isProduction } from "@/lib/site";

/** A part of a text that says nothing about Robinhood Chain itself. */
export function TestNetworkOnly({ children }: { readonly children: ReactNode }) {
  return isProduction ? null : children;
}
