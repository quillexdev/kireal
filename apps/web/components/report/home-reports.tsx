"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { Amount } from "@/components/ui/amount";
import { Section } from "@/components/ui/section";
import { DataTable } from "@/components/ui/table";
import { Ago } from "@/components/ui/time";
import { getJson, type Page, paths, type ReportItem } from "@/lib/api";
import { amountText, countText, formatRatio, momentText, share, symbolOf } from "@/lib/format";
import { quoteUnit } from "@/lib/report";
import { FaceAndContent } from "./face-and-content";

export const HOME_REPORTS = 50;
type Reports = Page<ReportItem>;

const useReports = (initial: Reports | null) =>
  useQuery({
    queryKey: ["reports"],
    queryFn: ({ signal }) => getJson<Reports>(paths.reports(HOME_REPORTS), { signal }),
    ...(initial && { initialData: initial }),
    // The page stays as it was opened, so nothing changes while somebody reads it.
    staleTime: Number.POSITIVE_INFINITY,
  }).data?.items;

/** The newest report that Uniswap's quoter agrees with. Before there is one, the picture only explains itself. */
export function HomePicture({ initial }: { readonly initial: Reports | null }) {
  const report = useReports(initial)?.find(
    ({ chainCheck, exitFull, face }) => chainCheck === "match" && exitFull !== null && face !== "0",
  );
  if (!report) {
    return (
      <FaceAndContent
        hash="0x4b697265616c"
        share={0.36}
        label="The outline is a token's face value. The filled part is its exit value, which is what the pools would really pay."
        draw
      />
    );
  }
  const { hash, token, quote, blockNumber, blockTime } = report;
  const [face, exit, unit] = [BigInt(report.face), BigInt(report.exitFull ?? 0), quoteUnit(quote)];
  return (
    <figure>
      <FaceAndContent
        hash={hash}
        share={share(exit, face)}
        face={amountText(face, unit)}
        exit={amountText(exit, unit)}
        label={`If all ${amountText(BigInt(report.sellable), token)} that can be sold went to the pools now, sellers would get ${amountText(exit, unit)}. That's ${formatRatio(exit, face)} of its ${amountText(face, unit)} face value.`}
        draw
      />
      <figcaption className="mt-3 text-15">
        <Link href={`/r/${hash}`} className="link inline-flex min-h-11 items-center">
          <span>
            <bdi>{symbolOf(token)}</bdi> at block {countText(Number(blockNumber))}, {momentText(blockTime)}
          </span>
        </Link>
      </figcaption>
    </figure>
  );
}

export function RecentReports({ initial }: { readonly initial: Reports | null }) {
  const reports = useReports(initial)?.slice(0, 10) ?? [];
  if (reports.length === 0) return null;
  return (
    <Section title="Recent reports">
      <DataTable
        caption="Recent reports"
        rows={reports}
        keyOf={({ hash }) => hash}
        columns={[
          {
            title: "Token",
            head: true,
            render: ({ hash, token }) => (
              <Link href={`/r/${hash}`} className="link inline-flex min-h-11 items-center sm:min-h-0">
                <bdi>{symbolOf(token)}</bdi>
              </Link>
            ),
          },
          {
            title: "Face value",
            end: true,
            render: ({ face, quote }) => <Amount value={face} unit={quoteUnit(quote)} />,
          },
          {
            title: "Exit value",
            end: true,
            render: ({ exitFull, quote }) =>
              exitFull === null ? (
                <span className="text-muted">Not quoted</span>
              ) : (
                <Amount value={exitFull} unit={quoteUnit(quote)} className="text-streak" />
              ),
          },
          {
            title: "Exit ratio",
            end: true,
            render: ({ exitFull, face }) => (exitFull === null ? "" : formatRatio(BigInt(exitFull), BigInt(face))),
          },
          { title: "Time", end: true, render: ({ blockTime }) => <Ago at={blockTime} className="text-muted" /> },
        ]}
      />
    </Section>
  );
}
