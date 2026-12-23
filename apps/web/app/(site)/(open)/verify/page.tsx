import type { Metadata } from "next";
import { VerifyPage } from "@/components/verify/verify-page";
import { paths, type Report } from "@/lib/api";
import { readReport } from "@/lib/inputs";
import { early } from "@/lib/server";

export const metadata: Metadata = {
  title: "Verify",
  description:
    "Compute any of Kireal's reports again in your browser, and read its inputs again from a node of your choice.",
  alternates: { canonical: "/verify" },
};

export default async function Page({ searchParams }: PageProps<"/verify">) {
  const { report } = await searchParams;
  const given = typeof report === "string" ? report : "";
  const { value: hash } = readReport(given);
  return <VerifyPage given={given} initial={hash ? await early<Report>(paths.report(hash), 10) : null} />;
}
