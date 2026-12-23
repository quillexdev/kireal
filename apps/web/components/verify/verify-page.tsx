"use client";

import type { Route } from "next";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { PageLink, VERIFY } from "@/components/site/page-link";
import { CodeBlock } from "@/components/ui/code";
import { Facts, Section } from "@/components/ui/section";
import type { Report } from "@/lib/api";
import { type Read, readReport, readSnapshot } from "@/lib/inputs";
import { isProduction, site } from "@/lib/site";
import { FileCheck } from "./file-check";
import { ReportCheck } from "./report-check";
import { VerifyForm } from "./verify-form";

interface Chosen {
  readonly name: string;
  readonly read: Read<Uint8Array<ArrayBuffer>>;
}
interface Asked {
  /** What stands behind ?report= in the URL. Without it, the page is about the file. */
  readonly text: string;
  /** Every question has a number of its own, so that the same one starts over. */
  readonly run: number;
}

interface VerifyPageProps {
  /** What stood behind ?report= when the page was loaded. */
  readonly given: string;
  /** That report, if the server already had it. */
  readonly initial: Report | null;
}

/** Checks a published report or a snapshot file by computing it again in this browser. */
export function VerifyPage({ given, initial }: VerifyPageProps) {
  const [asked, setAsked] = useState<Asked>({ text: given, run: 0 });
  const [chosen, setChosen] = useState<Chosen | null>(null);
  /** The number of the file that is being read. */
  const [reading, setReading] = useState(0);
  const [node, setNode] = useState("");
  const count = useRef(0);

  const follow = useEffectEvent(() => {
    const text = new URLSearchParams(window.location.search).get("report") ?? "";
    // A link inside the page also ends up here, and that's no reason to start over.
    if (text !== asked.text) setAsked({ text, run: ++count.current });
  });
  useEffect(() => {
    const onPopState = () => follow();
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const ask = (hash: string) => {
    if (hash !== asked.text) window.history.pushState(null, "", `${VERIFY}?report=${hash}`);
    setAsked({ text: hash, run: ++count.current });
  };
  const choose = async (files: readonly File[]) => {
    const [file] = files;
    if (!file) return;
    const run = ++count.current;
    setReading(run);
    const read = files.length === 1 ? await readSnapshot(file) : { problem: "Choose a single file." };
    // Somebody was faster than the disk, and has already asked for something else.
    if (run !== count.current) return;
    setChosen({ name: file.name, read });
    setAsked({ text: "", run });
    if (window.location.search !== "") window.history.pushState(null, "", VERIFY);
  };

  const wanted = asked.text === "" ? null : readReport(asked.text);
  const hash = wanted?.value ?? null;
  const file = asked.text === "" ? chosen : null;
  const isAbout = hash !== null || file?.read.value !== undefined;
  return (
    <div className={`sheet pb-12 ${isAbout ? "pt-8 sm:pt-12" : "pt-10 sm:pt-18"}`}>
      <h1 className={isAbout ? "text-22" : "text-42 tracking-[-0.025em] sm:text-64"}>Check a report yourself.</h1>
      {!isAbout && (
        <p className="measure mt-5 text-17 text-muted sm:text-22">
          Every report comes with everything it was made from. Your browser can compute it again, and read the same
          block from a node that you choose.
        </p>
      )}
      <div className={isAbout ? "mt-4" : "mt-8 sm:mt-10"}>
        <VerifyForm
          given={asked.text}
          problem={wanted?.problem ?? null}
          fileProblem={file?.read.problem ?? null}
          isMain={!isAbout}
          isReading={reading > asked.run}
          onAsk={ask}
          onChoose={(files) => void choose(files)}
        />
      </div>
      <div className="mt-10 sm:mt-14">
        {hash && (
          <ReportCheck
            key={asked.run}
            run={asked.run}
            hash={hash}
            initial={initial?.hash === hash ? initial : null}
            node={node}
            onNode={setNode}
          />
        )}
        {file?.read.value && (
          <FileCheck
            key={asked.run}
            run={asked.run}
            name={file.name}
            snapshot={file.read.value}
            node={node}
            onNode={setNode}
          />
        )}
        <Section title="What this shows">
          <Facts
            items={[
              [
                "The numbers",
                "Your browser runs the report's inputs through Kireal's engine. If the same hash comes out, every number in the report follows from its inputs.",
              ],
              [
                "The inputs",
                "Your browser reads the same block again. If the node says the same in every line, the report was made from what was on the chain.",
              ],
            ]}
          />
          <PageLink href={"/docs/recompute" as Route} className="link mt-3 inline-flex min-h-11 items-center">
            Read more about recomputing
          </PageLink>
        </Section>
        <Section title="Without this site">
          <p className="measure mb-5">
            Kireal's command line tool does both on your own computer. It also asks Uniswap's quoter about every part of
            every sale.
          </p>
          <CodeBlock what="command">{commandFor(hash)}</CodeBlock>
          <PageLink href={"/docs/command-line" as Route} className="link mt-3 inline-flex min-h-11 items-center">
            Get the command line tool
          </PageLink>
        </Section>
      </div>
    </div>
  );
}

/** The tool only knows the contracts of Robinhood Chain by itself. */
const commandFor = (hash: string | null) =>
  `node packages/cli/dist/main.js check ${hash ?? "{report hash}"} --rpc ${site.rpcUrl}${isProduction ? "" : ` --api ${site.apiUrl}`}`;
