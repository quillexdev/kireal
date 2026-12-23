"use client";

import type { Launch } from "@kireal/service-shared/launch";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect } from "react";
import { Loading, NoAnswer } from "@/components/status/no-answer";
import { useLive } from "@/components/status/use-live";
import { CrossIcon } from "@/components/ui/icons";
import { Section } from "@/components/ui/section";
import { useNow } from "@/components/ui/time";
import { getJson, paths } from "@/lib/api";
import { ApiError } from "@/lib/errors";
import { momentText } from "@/lib/format";
import { site } from "@/lib/site";
import { MainnetFunds, TestnetFunds } from "./funds";
import { type NextStep, nextStepOf, titleOf } from "./next-step";
import { Checks, nameOf, Steps } from "./steps";

const EVERY_MS = 10_000;

/** The API answers with a 404 until the autopilot has written something. */
type Answer = Launch | "missing";
const ask = (signal: AbortSignal): Promise<Answer> =>
  getJson<Launch>(paths.launch(), { signal }).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 404) return "missing";
    throw error;
  });

export const LaunchPage = ({ initial }: { readonly initial: Answer | null }) => (
  <div className="sheet pt-8 pb-12 sm:pt-12">{initial === "missing" ? <NoNews /> : <Progress initial={initial} />}</div>
);

/** While there is nothing, Kireal's own server does the asking, because browsers report every 404 as an error. */
function NoNews() {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible" && navigator.onLine) router.refresh();
    }, EVERY_MS);
    return () => clearInterval(timer);
  }, [router]);
  return (
    <Headline
      title="No news from the autopilot yet."
      text="It deploys Kireal's contracts and tests them. As soon as it has written something, you see it here."
    />
  );
}

function Progress({ initial }: { readonly initial: Launch | null }) {
  const now = useNow();
  const live = useLive<Answer>("launch", ask, { everyMs: EVERY_MS, initial });
  const { data, trouble, isOld, lastAnswer } = live;
  if (trouble) {
    return (
      <Headline title={trouble} text="This page can't tell how far the deployment is until Kireal's server answers.">
        <NoAnswer live={live} />
      </Headline>
    );
  }
  if (data === "missing") return <NoNews />;
  // An old amount or address may not be right any more.
  const next = data && !isOld ? nextStepOf(data, now) : null;
  return (
    <Headline title={next ? titleOf(next) : "Checking."} text={next ? explanationOf(next) : checkingText(lastAnswer)}>
      {next && data && <WhatToDo next={next} launch={data} />}
      {data ? <Details launch={data} /> : <Loading />}
    </Headline>
  );
}

interface HeadlineProps {
  readonly title: string;
  readonly text: string;
  /** What comes below it. It isn't read out when it changes. */
  readonly children?: ReactNode;
}
const Headline = ({ title, text, children }: HeadlineProps) => (
  <>
    <div aria-live="polite">
      <h1 className="max-w-[25em] text-30 tracking-[-0.015em] sm:text-42">{title}</h1>
      <p className="measure mt-4 text-17 text-muted sm:text-22">{text}</p>
    </div>
    {children}
  </>
);

const checkingText = (lastAnswer: number | null) =>
  `Kireal's server is being asked how far the deployment is.${lastAnswer === null ? "" : ` What you see below is from ${momentText(lastAnswer)}.`}`;

const ENOUGH = "Once there's enough, everything else happens by itself.";
const EXPLANATIONS: Record<Exclude<NextStep["kind"], "funds">, string> = {
  pricing: "This page changes by itself.",
  working: "This page changes by itself.",
  watching: "The checks for mainnet run after that.",
  failed: "Nothing goes to mainnet before all of them pass.",
  attention: "The autopilot has stopped here, and it won't send anything until this is solved.",
  live: "Locks and anchors are open to everybody.",
};
const explanationOf = (next: NextStep) =>
  next.kind !== "funds"
    ? EXPLANATIONS[next.kind]
    : next.network === "testnet"
      ? `Testnet ETH is free, and has no value. ${ENOUGH}`
      : ENOUGH;

/** Where to send funds, or what stands in the way. */
function WhatToDo({ next, launch }: { readonly next: NextStep; readonly launch: Launch }) {
  switch (next.kind) {
    case "funds":
      return next.network === "testnet" ? (
        <TestnetFunds
          address={next.address}
          required={BigInt(launch.testnet.requiredWei ?? next.missing)}
          balance={BigInt(launch.testnet.balanceWei)}
        />
      ) : (
        <MainnetFunds address={next.address} required={next.missing} />
      );
    case "failed":
      return <Reasons items={next.items.map(({ id, label, detail }) => ({ id, name: label, text: detail }))} />;
    case "attention":
      return <Reasons items={next.steps.map(({ id, note }) => ({ id, name: `${id}: ${nameOf(id)}`, text: note }))} />;
    default:
      return null;
  }
}

interface Reason {
  readonly id: string;
  readonly name: string;
  readonly text: string | null;
}
const Reasons = ({ items }: { readonly items: readonly Reason[] }) => (
  <ul className="mt-8 flex flex-col gap-4">
    {items.map(({ id, name, text }) => (
      <li key={id} className="flex gap-3">
        <CrossIcon className="mt-1 shrink-0 text-danger" />
        <div className="min-w-0">
          <p className="font-medium">{name}</p>
          {text && <p className="measure text-15 text-muted">{text}</p>}
        </div>
      </li>
    ))}
  </ul>
);

function Details({ launch: { commit, testnet, gate, mainnet } }: { readonly launch: Launch }) {
  return (
    <div className="mt-12 sm:mt-14">
      <Section
        title="Test network"
        note="Robinhood Chain Testnet. Everything is tried here first, with coins that have no value."
      >
        <Steps network="testnet" steps={testnet.steps} />
      </Section>
      <Section
        title="Checks for mainnet"
        note={
          <>
            Every one of them has to pass before anything goes to mainnet. They're about{" "}
            <a href={`${site.repoUrl}/commit/${commit}`} target="_blank" rel="noreferrer" className="link">
              version {commit.slice(0, 7)}
            </a>
            {gate.checkedAt !== null && `, and ran on ${momentText(gate.checkedAt)}`}.
          </>
        }
      >
        {gate.items.length > 0 ? <Checks gate={gate} /> : "They run after the 24 hours on the test network."}
      </Section>
      <Section title="Mainnet" note="Robinhood Chain. Here Kireal opens to everybody, and funds are real.">
        <Steps network="mainnet" steps={mainnet.steps} />
      </Section>
    </div>
  );
}
