"use client";

import { type EngineCode, isEngineCode, KirealError, type Value } from "@kireal/engine";
import { type ReactNode, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy";
import { CheckIcon, CrossIcon } from "@/components/ui/icons";
import { Skeleton } from "@/components/ui/states";
import { useQuery } from "@/lib/query";
import { site } from "@/lib/site";
import type { MathFunction } from "./math-functions";

/** The contract is asked when somebody has stopped typing for this long. */
const PAUSE_MS = 500;

/** Whether a text has stayed the same for a while. */
function useSettled(text: string): boolean {
  const [settled, setSettled] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(text), PAUSE_MS);
    return () => clearTimeout(timer);
  }, [text]);
  return settled === text;
}

/** What the engine gets. It refuses some numbers, and says with a code why. */
function compute({ call }: MathFunction, values: readonly Value[]): bigint[] | EngineCode {
  try {
    return call.run(values);
  } catch (error) {
    if (error instanceof KirealError && isEngineCode(error.code)) return error.code;
    throw error;
  }
}

interface MathResultProps {
  readonly math: MathFunction;
  /** One for every input. */
  readonly values: readonly Value[];
  /** Whether KirealMath exists, so that it can be asked too. */
  readonly isOnChain: boolean;
}

/** What this browser gets, next to what the contract says. */
export function MathResult({ math, values, isOnChain }: MathResultProps) {
  const { call, outputs, refusals } = math;
  const own = compute(math, values);
  const isSettled = useSettled(values.join());
  const contract = useQuery({
    queryKey: ["math", call.name, ...values.map(String)],
    queryFn: async () => {
      const { askMath, createRpc } = await import("@/lib/chain");
      return askMath(createRpc([site.rpcUrl]), site.contracts.math, call, values);
    },
    enabled: isOnChain && isSettled,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const refusal = typeof own === "string" ? (refusals[own] ?? "It can't work with these numbers.") : null;
  const theirs = contract.data;
  const isSame = typeof own === "string" ? theirs === null : own.join() === theirs?.join();

  if (!isOnChain) {
    return refusal ? (
      <p className="border-line-strong border-l-2 py-1 pl-5">No result. {refusal}</p>
    ) : (
      <Lines outputs={outputs} values={own as bigint[]}>
        {(i) => <Digits value={(own as bigint[])[i]} />}
      </Lines>
    );
  }
  return (
    <div
      className={`border-l-2 pl-5 ${theirs === undefined ? "border-line-strong" : isSame ? "border-ok" : "border-danger"}`}
    >
      <Verdict
        state={theirs !== undefined ? (isSame ? "same" : "different") : contract.isError ? "failed" : "asking"}
        onRetry={() => void contract.refetch()}
      />
      {theirs !== undefined && !isSame && <Different math={math} values={values} />}
      {refusal && isSame && (
        <p className="measure mt-1">
          Both refuse {values.length === 1 ? "this number" : "these numbers"}. {refusal}
        </p>
      )}
      {!(refusal && isSame) && (
        <Lines outputs={outputs} values={typeof own === "string" ? [] : own}>
          {(i) => (
            <span className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-3 gap-y-1">
              <span className="text-muted">Your browser</span>
              {typeof own === "string" ? <span>No result. {refusal}</span> : <Digits value={own[i]} />}
              <span className="text-muted">KirealMath</span>
              {theirs === undefined ? (
                contract.isError ? (
                  <span className="text-muted">No answer</span>
                ) : (
                  <Skeleton className="my-1 h-4 w-48" />
                )
              ) : theirs === null ? (
                <span>No result. It refuses these numbers.</span>
              ) : (
                <Digits value={theirs[i]} />
              )}
            </span>
          )}
        </Lines>
      )}
    </div>
  );
}

function Verdict({
  state,
  onRetry,
}: {
  readonly state: "asking" | "same" | "different" | "failed";
  readonly onRetry: () => void;
}) {
  const looks = {
    asking: "text-muted",
    same: "font-medium text-22 text-ok",
    different: "font-medium text-22 text-danger",
    failed: "",
  };
  const words = {
    asking: "Asking the contract",
    same: "Same",
    different: "Different",
    failed: "The contract couldn't be asked.",
  };
  return (
    <div className="flex min-h-11 flex-wrap items-center gap-x-5">
      <p role="status" className={`flex items-center gap-2 ${looks[state]}`}>
        {state === "same" && <CheckIcon />}
        {state === "different" && <CrossIcon />}
        {words[state]}
      </p>
      {state === "failed" && (
        <Button variant="quiet" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

function Different({ math: { call }, values }: Pick<MathResultProps, "math" | "values">) {
  const asked = `${call.name}(${values.join(", ")})`;
  const query = new URLSearchParams({ title: `${call.name} gives another result than the contract`, body: asked });
  return (
    <p className="measure mt-1 mb-4">
      Your browser and the contract should always get the same. Please{" "}
      <a href={`${site.repoUrl}/issues/new?${query}`} target="_blank" rel="noreferrer" className="link">
        tell us about it
      </a>
      .
    </p>
  );
}

interface LinesProps {
  readonly outputs: readonly string[];
  /** What the button next to each output copies. */
  readonly values: readonly bigint[];
  readonly children: (i: number) => ReactNode;
}

/** One line for each output of a function. */
function Lines({ outputs, values, children }: LinesProps) {
  return (
    <dl className="text-15">
      {outputs.map((label, i) => (
        <div
          key={label}
          className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-1 border-line border-b py-3 first:border-t sm:grid-cols-[11rem_minmax(0,auto)_auto] sm:justify-start"
        >
          <dt className="font-medium">{label}</dt>
          <dd className="col-span-2 row-start-2 min-w-0 sm:col-span-1 sm:col-start-2 sm:row-start-1">{children(i)}</dd>
          {values[i] !== undefined && (
            <dd className="col-start-2 row-start-1 sm:col-start-3 sm:-ml-4">
              <CopyButton
                text={String(values[i])}
                what={label.replace(/^[A-Z](?=[a-z])/, (letter) => letter.toLowerCase())}
              />
            </dd>
          )}
        </div>
      ))}
    </dl>
  );
}

const Digits = ({ value }: { readonly value: bigint | undefined }) => (
  <span className="min-w-0 break-all font-mono">{String(value)}</span>
);
