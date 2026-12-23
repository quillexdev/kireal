import { notFound } from "next/navigation";
import { PICTURE, reportImage, siteImage } from "@/components/share/picture";
import { paths, type Token } from "@/lib/api";
import { answerText } from "@/lib/report";
import { early } from "@/lib/server";

/** The newest report that the token's page shows, if there is one. */
async function load(address: string) {
  const token = await early<Token>(paths.token(address.toLowerCase()), 10);
  return token?.reports.ETH ?? token?.reports.USDG;
}
const isAddress = (text: string) => /^0x[0-9a-f]{40}$/i.test(text);

// Next.js would store every answer itself, also a 404. So only the headers decide how long a picture is kept.
export const dynamic = "force-dynamic";

export async function generateImageMetadata({ params }: { params: { address: string } }) {
  const report = isAddress(params.address) ? await load(params.address) : null;
  return [{ id: "answer", alt: report ? answerText(report) : "Kireal", ...PICTURE }];
}

export default async function Image({ params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  if (!isAddress(address)) notFound();
  const report = await load(address);
  return report ? reportImage(report, 300) : siteImage(60);
}
