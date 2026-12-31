"use client";

import { CheckTag } from "@/components/report/check-tag";
import { Facts, Section } from "@/components/ui/section";
import { DataTable } from "@/components/ui/table";
import { Ago } from "@/components/ui/time";
import { getJson, paths, type Status } from "@/lib/api";
import { countText, dayText, momentText, plural } from "@/lib/format";
import type { CheckView } from "@/lib/report";
import { PROOF, SECOND_ENGINE } from "@/lib/second-engine";
import { explorer, networkName } from "@/lib/site";
import { Loading, NoAnswer } from "./no-answer";
import { LOCKS_GO_ON, type Summary, summaryOf } from "./summary";
import { type Live, useLive } from "./use-live";

const EVERY_MS = 15_000;

const SERVICES = {
  api: ["API", "Answers this website, and everybody else who asks"],
  indexer: ["Indexer", "Follows locks, anchors and new Uniswap v4 pools on the chain"],
  reporter: ["Reporter", "Reads pools and makes reports"],
} as const satisfies Record<Status["services"][number]["name"], readonly [string, string]>;
const STATES = {
  ok: { tone: "ok", text: "Working" },
  delayed: { tone: "warn", text: "Delayed" },
  down: { tone: "danger", text: "Down" },
} as const satisfies Record<Status["services"][number]["state"], CheckView>;
/** The server answers, but it can't look this up. */
const UNKNOWN = "Unknown right now";

export function StatusPage({ initial }: { readonly initial: Status | null }) {
  const live = useLive("status", (signal) => getJson<Status>(paths.status(), { signal }), {
    everyMs: EVERY_MS,
    initial,
  });
  const { title, text } = headlineOf(live);
  return (
    <div className="sheet pt-10 pb-12 sm:pt-18">
      <div aria-live="polite">
        <h1 className="max-w-[17em] text-42 tracking-[-0.025em] sm:text-64">{title}</h1>
        <p className="measure mt-5 text-17 text-muted sm:text-22">{text}</p>
      </div>
      {live.trouble ? <NoAnswer live={live} /> : live.data ? <Details status={live.data} /> : <Loading />}
    </div>
  );
}

function headlineOf({ data, trouble, isOld, lastAnswer }: Live<Status>): Summary {
  if (trouble)
    return { title: trouble, text: `This page can't tell how the rest is doing until it answers. ${LOCKS_GO_ON}` };
  if (data && !isOld) return summaryOf(data);
  return {
    title: "Checking.",
    text: `Kireal's server is being asked how everything is doing.${lastAnswer === null ? "" : ` What you see below is from ${momentText(lastAnswer)}.`}`,
  };
}

function Details({ status }: { readonly status: Status }) {
  const { services, latestBlock, chainId, v4IndexPercent, last24h, recompute, engine } = status;
  return (
    <div className="mt-12 sm:mt-14">
      <Section title="Services">
        <DataTable
          caption="Services, and when each of them was last seen"
          rows={services}
          keyOf={({ name }) => name}
          columns={[
            {
              title: "Service",
              head: true,
              render: ({ name }) => (
                <>
                  {SERVICES[name][0]}
                  <span className="block font-normal text-15 text-muted">{SERVICES[name][1]}</span>
                </>
              ),
            },
            { title: "State", render: ({ state }) => <CheckTag {...STATES[state]} /> },
            {
              title: "Last seen",
              end: true,
              // Without its database, the server can't look up when a service was there.
              render: ({ lastSeen }) => (lastSeen ? <Ago at={lastSeen} /> : last24h ? "Never" : UNKNOWN),
            },
          ]}
        />
      </Section>
      <Section title="Chain">
        <Facts
          items={[
            ["Network", `${networkName}, chain ID ${chainId}`],
            ["Newest block", latestBlock === null ? UNKNOWN : <Block key="block" number={latestBlock} />],
            ["Searched for v4 pools", v4IndexPercent === null ? UNKNOWN : searchedText(v4IndexPercent)],
          ]}
        />
      </Section>
      <Section title="Last 24 hours">
        <LastDay day={last24h} />
      </Section>
      <Section
        title="Old reports"
        note="Kireal picks some at random and computes them again, to see whether the result is still the same."
      >
        {recompute === null ? (
          UNKNOWN
        ) : recompute.run === 0 ? (
          "No old reports were computed again in the last 30 days."
        ) : (
          <Matched {...recompute} what="gave the same result in the last 30 days." />
        )}
      </Section>
      <Section
        title="Engines"
        note="Two engines, written separately, compute every sale. If their results differ, there is no report."
      >
        <Engine engine={engine} />
      </Section>
    </div>
  );
}

function Block({ number }: { readonly number: string }) {
  const href = explorer("block", number);
  const text = countText(Number(number));
  if (!href) return text;
  return (
    <a href={href} target="_blank" rel="noreferrer" className="link -my-3 inline-flex min-h-11 items-center">
      {text}
    </a>
  );
}

/** How many of those that ran came out right. It only calls for attention if some didn't. */
function Matched({ matched, run, what }: { readonly matched: number; readonly run: number; readonly what: string }) {
  const text = `${countText(matched)} of ${countText(run)} ${what}`;
  return matched === run ? text : <CheckTag tone="warn" text={text} />;
}

const searchedText = (percent: number) =>
  percent === 100
    ? "The whole chain"
    : `${percent}% of the chain. Until the rest is done, reports can miss some pools.`;

/** The API counts tenths. */
const secondsText = (n: number) => (n === 0 ? "Less than 0.1 seconds" : n === 1 ? "1 second" : `${n} seconds`);

function LastDay({ day }: { readonly day: Status["last24h"] }) {
  if (day === null) return UNKNOWN;
  const { reports, medianSeconds, checksRun, checksMatched, failed } = day;
  if (reports === 0 && failed === 0) return "No reports in the last 24 hours.";
  return (
    <Facts
      items={[
        ["Reports", reports === 0 ? "None" : countText(reports)],
        medianSeconds !== null && ["Median time", secondsText(medianSeconds)],
        reports > 0 && [
          "Chain checks",
          checksRun === 0 ? (
            "None could run"
          ) : (
            <Matched key="checks" matched={checksMatched} run={checksRun} what="matched Uniswap's quoter" />
          ),
        ],
        ["Failed on our side", failed === 0 ? "None" : plural(failed, "report")],
      ]}
    />
  );
}

const day = (time: string) => dayText(Date.parse(time) / 1_000);
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function Engine({ engine }: { readonly engine: Status["engine"] }) {
  const { level, version, testedAt, provedAt, properties } = engine;
  return (
    <>
      <p className="measure text-22">{SECOND_ENGINE[level]}</p>
      <p className="mt-1 mb-8 text-15 text-muted">
        Version {version}. Tested on {day(testedAt)}
        {provedAt && `, proved on ${day(provedAt)}`}.
      </p>
      <DataTable
        caption="What was checked about the second engine"
        rows={properties}
        keyOf={({ id }) => id}
        columns={[
          { title: "What holds", head: true, render: ({ statement }) => statement },
          { title: "Result", render: ({ status }) => PROOF[status] },
          {
            title: "How it was checked",
            render: ({ evidence }) => <span className="text-muted">{capital(evidence)}</span>,
          },
        ]}
      />
    </>
  );
}
