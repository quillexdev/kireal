import { notFound } from "next/navigation";
import { PICTURE, reportImage, siteImage } from "@/components/share/picture";
import { paths, type Report } from "@/lib/api";
import { answerText } from "@/lib/report";
import { earlyOrMissing } from "@/lib/server";

const load = async (hash: string) =>
  /^0x[0-9a-f]{64}$/.test(hash) ? await earlyOrMissing<Report>(paths.report(hash), 10) : "missing";

// Next.js would store every answer itself, also a 404. So only the headers decide how long a picture is kept.
export const dynamic = "force-dynamic";

export async function generateImageMetadata({ params }: { params: { hash: string } }) {
  const report = await load(params.hash);
  const alt = report && report !== "missing" ? answerText(report) : "Kireal";
  return [{ id: "answer", alt, ...PICTURE }];
}

export default async function Image({ params }: { params: Promise<{ hash: string }> }) {
  const report = await load((await params).hash);
  if (report === "missing") notFound();
  // A report never changes. Without an answer from the API, somebody may soon ask again.
  return report ? reportImage(report, 31_536_000) : siteImage(60);
}
