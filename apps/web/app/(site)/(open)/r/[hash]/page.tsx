import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ReportPage } from "@/components/report/report-page";
import { paths, type Report } from "@/lib/api";
import { countText, symbolOf } from "@/lib/format";
import { answerText } from "@/lib/report";
import { earlyOrMissing, forTitle } from "@/lib/server";

const isHash = (text: string) => /^0x[0-9a-f]{64}$/.test(text);

export async function generateMetadata({ params }: PageProps<"/r/[hash]">): Promise<Metadata> {
  const { hash } = await params;
  if (!isHash(hash)) return {};
  const alternates = { canonical: `/r/${hash}` };
  const report = await forTitle<Report>(paths.report(hash));
  if (!report || report === "missing") return { title: "Report", alternates };
  return {
    title: `${symbolOf(report.token)} at block ${countText(Number(report.blockNumber))}`,
    description: answerText(report),
    alternates,
  };
}

export default async function Page({ params }: PageProps<"/r/[hash]">) {
  const { hash } = await params;
  const report = isHash(hash) ? await earlyOrMissing<Report>(paths.report(hash)) : "missing";
  if (report === "missing") notFound();
  return <ReportPage hash={hash} initial={report} />;
}
