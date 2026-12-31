import type { Launch } from "@kireal/service-shared/launch";
import type { ReactNode } from "react";
import { CheckTag } from "@/components/report/check-tag";
import { CopyButton } from "@/components/ui/copy";
import { momentText, shortHex } from "@/lib/format";
import { explorer, site } from "@/lib/site";
import type { Network, Step } from "./next-step";

/** The steps of docs/15 section 5, in words for the owner. */
const NAMES: Record<Network, Readonly<Record<string, string>>> = {
  testnet: {
    T1: "Wait for testnet ETH",
    T2: "Deploy the three contracts",
    T3: "Check what was deployed",
    T4: "Set up Uniswap pools to test with",
    T5: "Publish the source code in the block explorer",
    T6: "Test every part of Kireal",
    T7: "Watch everything for 24 hours",
    T8: "Run the checks for mainnet",
  },
  mainnet: {
    M1: "Wait until every check has passed",
    M2: "Wait for ETH on mainnet",
    M3: "Deploy and check the three contracts",
    M4: "Try a small lock with real funds",
    M5: "Open locks and anchors to everybody",
  },
};
export const nameOf = (id: string) => NAMES.testnet[id] ?? NAMES.mainnet[id] ?? id;

/** Every step that there is, also those that nobody has written anything about yet. */
function allSteps(network: Network, steps: readonly Step[]): readonly Step[] {
  const known = Object.keys(NAMES[network]);
  return [
    ...known.map(
      (id) => steps.find((step) => step.id === id) ?? { id, state: "pending" as const, tx: null, note: null, at: null },
    ),
    ...steps.filter(({ id }) => !known.includes(id)),
  ];
}

export const Steps = ({ network, steps }: { readonly network: Network; readonly steps: readonly Step[] }) => (
  <ol>
    {allSteps(network, steps).map(({ id, state, tx, note, at }) => (
      <Line key={id} mark={id} name={nameOf(id)} result={<StepState state={state} />} note={note}>
        <div className="flex flex-wrap items-center gap-x-5">
          {at !== null && <time dateTime={new Date(at * 1_000).toISOString()}>{momentText(at)}</time>}
          {tx && <Transaction hash={tx} network={network} step={id} />}
        </div>
      </Line>
    ))}
  </ol>
);

export const Checks = ({ gate: { items, checkedAt } }: { readonly gate: Launch["gate"] }) => (
  <ul>
    {items.map(({ id, label, passed, detail }) => (
      <Line
        key={id}
        name={label}
        result={
          checkedAt === null ? (
            <CheckTag tone="muted" text="Not checked yet" />
          ) : passed ? (
            <CheckTag tone="ok" text="Passed" />
          ) : (
            <CheckTag tone="danger" text="Didn't pass" />
          )
        }
        note={detail}
      />
    ))}
  </ul>
);

interface LineProps {
  readonly mark?: string;
  readonly name: string;
  readonly result: ReactNode;
  readonly note: string | null;
  readonly children?: ReactNode;
}
function Line({ mark, name, result, note, children }: LineProps) {
  return (
    <li className="flex items-baseline gap-4 border-line border-b pt-2 pb-3 text-15 first:border-t">
      {mark && <span className="w-6 shrink-0 text-muted">{mark}</span>}
      <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 sm:grid-cols-[minmax(0,1fr)_9rem] sm:gap-x-6">
        <p className="font-medium">{name}</p>
        {result}
        <div className="col-span-2 text-muted sm:col-span-1">
          {children}
          {note && <p className="measure">{note}</p>}
        </div>
      </div>
    </li>
  );
}

const STATES = {
  pending: { tone: "muted", text: "Not started" },
  done: { tone: "ok", text: "Done" },
  needs_agent: { tone: "danger", text: "Needs attention" },
} as const;
/** Half a circle for something that goes on, and a clock for something that waits. They stand still, because it can take a day. */
const SIGNS = {
  running: { text: "Running", path: "M10 3.5a6.5 6.5 0 0 1 0 13z", fill: "currentColor" },
  waiting: { text: "Waiting", path: "M10 6v4.5l3 1.5", fill: "none" },
} as const;

function StepState({ state }: { readonly state: Step["state"] }) {
  if (state !== "running" && state !== "waiting") return <CheckTag {...STATES[state]} />;
  const { text, path, fill } = SIGNS[state];
  return (
    <span className="inline-flex items-baseline gap-1.5">
      <svg
        viewBox="0 0 20 20"
        aria-hidden="true"
        className="h-[1lh] w-5 shrink-0 self-start fill-none stroke-[1.5] stroke-current"
      >
        <circle cx="10" cy="10" r="6.5" />
        <path d={path} fill={fill} />
      </svg>
      <span>{text}</span>
    </span>
  );
}

/** The site's own explorer belongs to the test network. The private chain has none, not even for its "mainnet". */
const MAINNET_EXPLORER = site.env === "staging" ? "https://robinhoodchain.blockscout.com" : null;

function Transaction({
  hash,
  network,
  step,
}: {
  readonly hash: string;
  readonly network: Network;
  readonly step: string;
}) {
  const href = network === "testnet" ? explorer("tx", hash) : MAINNET_EXPLORER && `${MAINNET_EXPLORER}/tx/${hash}`;
  const text = <span className="whitespace-nowrap font-mono text-[0.92em]">{shortHex(hash)}</span>;
  return (
    <span className="inline-flex items-center gap-x-1.5" title={hash}>
      Transaction{" "}
      {href ? (
        <a href={href} target="_blank" rel="noreferrer" className="link -my-3 inline-flex min-h-11 items-center">
          {text}
        </a>
      ) : (
        text
      )}
      <CopyButton text={hash} what={`transaction of step ${step}`} />
    </span>
  );
}
