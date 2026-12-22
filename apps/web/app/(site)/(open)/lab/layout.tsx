import type { ReactNode } from "react";
import { LabTabs } from "@/components/labs/lab-tabs";

export default function LabLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <LabTabs />
      {children}
    </>
  );
}
