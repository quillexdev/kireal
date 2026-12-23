import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { TokenPage } from "@/components/report/token-page";
import { paths, type Token } from "@/lib/api";
import { symbolOf } from "@/lib/format";
import { answerText } from "@/lib/report";
import { early, forTitle } from "@/lib/server";

const isAddress = (text: string) => /^0x[0-9a-f]{40}$/i.test(text);

export async function generateMetadata({ params }: PageProps<"/t/[address]">): Promise<Metadata> {
  const { address } = await params;
  if (!isAddress(address)) return {};
  const answer = await forTitle<Token>(paths.token(address.toLowerCase()));
  const token = answer === "missing" ? null : answer;
  const report = token?.reports.ETH ?? token?.reports.USDG;
  return {
    title: token ? `${symbolOf(token.token)} exit value` : "Exit value",
    ...(report && { description: answerText(report) }),
    alternates: { canonical: `/t/${address.toLowerCase()}` },
  };
}

export default async function Page({ params }: PageProps<"/t/[address]">) {
  const { address } = await params;
  if (!isAddress(address)) notFound();
  if (address !== address.toLowerCase()) permanentRedirect(`/t/${address.toLowerCase()}`);
  // A token that nobody asked about yet is unknown to the API. That's no reason to give up.
  return <TokenPage address={address} initial={await early<Token>(paths.token(address))} />;
}
