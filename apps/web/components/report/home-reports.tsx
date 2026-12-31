"use client";

import Link from "next/link";
import { Amount } from "@/components/ui/amount";
import { Section } from "@/components/ui/section";
import { DataTable } from "@/components/ui/table";
import { Ago } from "@/components/ui/time";
import { getJson, type Page, paths, type ReportItem } from "@/lib/api";
import { amountText, countText, formatRatio, momentText, share, shortHex } from "@/lib/format";
import { useQuery } from "@/lib/query";
import { HOME_REPORTS, quoteUnit } from "@/lib/report";
import { Warnings } from "./check-tag";
import { FaceAndContent } from "./face-and-content";

type Reports = Page<ReportItem>;

const useReports = (initial: Reports | null) =>
  useQuery({
    queryKey: ["reports"],
    queryFn: ({ signal }) => getJson<Reports>(paths.reports(HOME_REPORTS), { signal }),
    initialData: initial ?? undefined,
    // Whoever comes back gets the newest ones, and nothing changes while somebody reads. If this list were forgotten, the
    // server's copy would count as a new one, but the back button brings that along unchanged.
    gcTime: Number.POSITIVE_INFINITY,
  }).data?.items;

/** The newest report that nothing is wrong with. Before there is one, the picture only explains itself. */
export function HomePicture({ initial }: { readonly initial: Reports | null }) {
  const report = useReports(initial)?.find(
    ({ chainCheck, correction, exitFull, face }) =>
      chainCheck === "match" && !correction && exitFull !== null && face !== "0",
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
            <Name token={token} /> at block {countText(Number(blockNumber))}, {momentText(blockTime)}
          </span>
        </Link>
      </figcaption>
    </figure>
  );
}

/** Anybody can copy the symbol of a token, but not its address. */
const Name = ({ token }: Pick<ReportItem, "token">) => (
  <>
    <bdi>{token.symbol ?? "No symbol"}</bdi>{" "}
    <span className="whitespace-nowrap font-mono text-13 text-muted">{shortHex(token.address)}</span>
  </>
);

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
            // A long symbol and a warning get more lines, so that every number keeps its own. Next to an inline link,
            // the numbers stand on the first of them.
            render: ({ token, ...report }) => (
              <span className="block sm:max-w-46 xl:max-w-60">
                <Link href={`/r/${report.hash}`} className="link py-3.5 max-sm:inline-block max-sm:py-3">
                  <Name token={token} />
                </Link>
                <Warnings report={report} />
              </span>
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
          {
            title: "Time",
            end: true,
            render: ({ blockTime, blockNumber }) => (
              <span className="text-muted">
                <Ago at={blockTime} /> <span className="block text-13">Block {countText(Number(blockNumber))}</span>
              </span>
            ),
          },
        ]}
      />
    </Section>
  );
}
