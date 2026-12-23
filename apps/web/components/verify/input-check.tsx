"use client";

import type { Again, AgainProgress } from "@kireal/chain";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { useConfig } from "@/components/site/providers";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { CheckIcon, CrossIcon } from "@/components/ui/icons";
import { Section } from "@/components/ui/section";
import { ErrorState } from "@/components/ui/states";
import { type StepLine, StepProgress } from "@/components/ui/steps";
import type { Report } from "@/lib/api";
import { countText, plural } from "@/lib/format";
import { readNode } from "@/lib/inputs";
import { isProduction, site } from "@/lib/site";
import { IssueLink } from "./answer";
import { Differences } from "./differences";
import { nodeText } from "./node-text";
import { useInputCheck } from "./use-input-check";

interface InputCheckProps {
  readonly report: Report;
  /** The number of the block that the snapshot was read at. */
  readonly block: number;
  /** The bytes that gave the report's hash. */
  readonly snapshot: Uint8Array;
  /** The address of a node that somebody typed. There can be a key in it, so it's sent nowhere else. */
  readonly node: string;
  readonly onNode: (node: string) => void;
}

/** Reads the block of a report again from any node, and compares it with the report's inputs line by line. */
export function InputCheck({ report, block, snapshot, node, onNode }: InputCheckProps) {
  const config = useConfig();
  const { state, start, reset } = useInputCheck();
  const [mistake, setMistake] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const isRunning = state?.at === "running";
  const trouble = state?.at === "trouble" ? nodeText(state.code, state.said, block) : null;

  // Another address helps with most of them, so the keyboard goes back to the field, if it's still in this form.
  useEffect(() => {
    if (trouble && form.current?.contains(document.activeElement)) form.current.querySelector("input")?.focus();
  }, [trouble]);

  const ask = () => {
    const { value, problem = null } = node.trim() === "" ? { value: site.rpcUrl } : readNode(node);
    setMistake(problem);
    if (!value) return form.current?.querySelector("input")?.focus();
    const { blockHash, v4Pools } = report;
    start({ node: value, uniswap: config?.uniswap ?? null, snapshot, blockHash, v4Pools });
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!isRunning) ask();
  };
  return (
    <Section title="Check the inputs too">
      <p className="measure">
        So far, your browser has used the inputs that came with the report. It can also read block {countText(block)}{" "}
        again from a node, which is a computer that keeps a copy of the chain, and compare every line.
      </p>
      <form ref={form} onSubmit={submit} className="mt-6 flex max-w-[46rem] flex-col gap-3 sm:flex-row sm:items-start">
        <Field
          label="Address of a node"
          value={node}
          onChange={(event) => {
            onNode(event.target.value);
            // What another node has said doesn't belong to this address.
            setMistake(null);
            reset();
          }}
          readOnly={isRunning}
          error={mistake ?? trouble}
          hint={`Leave it empty to ask the public node that this site uses, at ${new URL(site.rpcUrl).host}.`}
          placeholder="https://…"
          inputMode="url"
          autoCapitalize="none"
          enterKeyHint="go"
          className="min-w-0 flex-1"
        />
        <Button
          type="submit"
          variant="primary"
          busy={isRunning}
          // On Robinhood Chain, the page knows Uniswap's contracts by itself.
          reason={isProduction || config ? null : "Waiting for Kireal's API"}
          className="sm:mt-7"
        >
          Check the inputs
        </Button>
      </form>
      <div className="mt-6 empty:mt-0">
        {isRunning && (
          <Progress
            {...state}
            block={block}
            onStop={() => {
              reset();
              // The button that was just used is gone.
              form.current?.querySelector("button")?.focus();
            }}
          />
        )}
        {state?.at === "done" && <Outcome again={state.again} hash={report.hash} block={block} snapshot={snapshot} />}
        {state?.at === "failed" &&
          (state.isList ? (
            <>
              <Verdict isMatch={false}>
                Kireal's list of this report's v4 pools is wrong, so its inputs can't be read again. Please tell us
                about it.
              </Verdict>
              <IssueLink title={`The list of v4 pools of report ${report.hash} is wrong`}>Open an issue</IssueLink>
            </>
          ) : (
            <ErrorState error={null} onRetry={ask} />
          ))}
      </div>
    </Section>
  );
}

const STAGES = ["finding", "reading", "comparing"] as const;

function Progress({
  stage,
  requests,
  block,
  onStop,
}: AgainProgress & { readonly block: number; readonly onStop: () => void }) {
  const texts = [`Finding block ${countText(block)}`, "Reading the token and its pools", "Comparing every line"];
  const now = STAGES.indexOf(stage);
  const steps = texts.map(
    (text, i): StepLine => ({ text, state: i < now ? "done" : i === now ? "running" : "waiting" }),
  );
  return (
    <>
      <StepProgress label="Reading the inputs again" steps={steps} />
      <p className="mt-1 flex flex-wrap items-center gap-x-5 pl-8 text-15 text-muted">
        {plural(requests, "request")} so far
        <Button variant="quiet" className="min-w-11" onClick={onStop}>
          Stop
        </Button>
      </p>
    </>
  );
}

interface OutcomeProps extends Pick<InputCheckProps, "block" | "snapshot"> {
  readonly again: Again;
  readonly hash: string;
}

function Outcome({ again, hash, block, snapshot }: OutcomeProps) {
  if (again.status === "same") {
    const lines = snapshot.reduce((count, byte) => (byte === NEW_LINE ? count + 1 : count), 0);
    return (
      <Verdict isMatch>
        The inputs are the same. This node says the same about block {countText(block)} in all {countText(lines)} lines.
      </Verdict>
    );
  }
  return (
    <>
      <Verdict isMatch={false}>
        {again.status === "impossible"
          ? `From what this node says about block ${countText(block)}, nobody could have made this report.`
          : `${plural(again.differences.length, "line isn't", "lines aren't")} the same.`}{" "}
        Either the report or this node is wrong. Try another node, and if it says the same, tell us about it.
      </Verdict>
      <IssueLink title={`The inputs of report ${hash} aren't the same`}>Open an issue</IssueLink>
      {again.status === "differs" && <Differences differences={again.differences} />}
    </>
  );
}
const NEW_LINE = 10;

function Verdict({ isMatch, children }: { readonly isMatch: boolean; readonly children: ReactNode }) {
  return (
    <div role="status" className={`border-l-2 py-1 pl-5 ${isMatch ? "border-ok" : "border-danger"}`}>
      <p className={`flex items-center gap-2 font-medium text-22 ${isMatch ? "text-ok" : "text-danger"}`}>
        {isMatch ? <CheckIcon /> : <CrossIcon />}
        {isMatch ? "Match" : "No match"}
      </p>
      <p className="measure mt-1">{children}</p>
    </div>
  );
}
