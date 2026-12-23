import type { Metadata } from "next";
import { StatusPage } from "@/components/status/status-page";
import { paths, type Status } from "@/lib/api";
import { early } from "@/lib/server";

export const metadata: Metadata = {
  title: "Status",
  description:
    "Whether Kireal's services are working, how much of the chain they have read, and how often its reports match Uniswap's quoter.",
  alternates: { canonical: "/status" },
};

export default async function Page() {
  // Next would hand out an answer from its cache once more after its time is over, however old it is.
  return <StatusPage initial={await early<Status>(paths.status(), 0)} />;
}
