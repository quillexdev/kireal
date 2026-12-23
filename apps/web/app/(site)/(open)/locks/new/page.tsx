import type { Metadata } from "next";
import { NewLocks } from "@/components/locks/new-locks";

export const metadata: Metadata = {
  title: "Create a lock",
  description:
    "Lock tokens on a schedule that nobody can change, including you. Type the schedules, paste them or load a file.",
  alternates: { canonical: "/locks/new" },
};

export default function NewLocksRoute() {
  return <NewLocks />;
}
