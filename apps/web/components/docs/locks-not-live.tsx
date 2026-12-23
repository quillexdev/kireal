"use client";

import { useConfig } from "@/components/site/providers";
import { Notice } from "@/components/ui/states";

/** Until people can create locks, the page about them says so. */
export function LocksNotLive() {
  const config = useConfig();
  if (!config || config.locksOpen) return null;
  return (
    <div className="mt-6">
      <Notice tone="plain">Locks aren't live on this network yet.</Notice>
    </div>
  );
}
