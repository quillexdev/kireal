import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ReportPage } from "@/components/report/report-page";
import { paths, type Report } from "@/lib/api";
import { countText, symbolOf } from "@/lib/format";
import { answerText } from "@/lib/report";
import { earlyOrMissing } from "@/lib/server";

const isHash = (text: string) => /^0x[0-9a-f]{64}$/.test(text);
const load = (hash: string) => earlyOrMissing<Report>(paths.report(hash), 10);

export async function generateMetadata({ params }: PageProps<"/r/[hash]">): Promise<Metadata> {
  const { hash } = await params;
  const report = isHash(hash) ? await load(hash) : null;
  if (!report || report === "missing") return { title: "Report" };
  return {
    title: `${symbolOf(report.token)} at block ${countText(Number(report.blockNumber))}`,
    description: answerText(report),
    alternates: { canonical: `/r/${hash}` },
  };
}

export default async function Page({ params }: PageProps<"/r/[hash]">) {
  const { hash } = await params;
  const report = isHash(hash) ? await load(hash) : "missing";
  if (report === "missing") notFound();
  return <ReportPage hash={hash} initial={report} />;
}
