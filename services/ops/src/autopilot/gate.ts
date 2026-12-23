import { readFileSync } from "node:fs";
import { createRpc } from "@kireal/chain";
import { settings } from "@kireal/db";
import type { Launch } from "@kireal/service-shared/launch";
import { eq } from "drizzle-orm";
import type { PublicClient } from "viem";
import { z } from "zod";
import type { OpsContext } from "../context.ts";

export type GateItem = Launch["gate"]["items"][number];

/** The checks of docs/12 section 7, in words for the owner. */
const LABELS = {
  rehearsal: "All suites passed three times in a row in the rehearsal",
  live: "Reports for 60 real tokens match Uniswap's quoter",
  testnet: "Every suite passed on the test network",
  contracts: "The contracts passed all of their own tests",
  review: "The last review found nothing new",
  watch: "The test network ran for 24 hours without a difference",
  nodes: "Production reads from two independent nodes",
  backup: "A backup was restored",
  license: "The contracts only contain code with the MIT license",
} as const;
export type GateId = keyof typeof LABELS;
/** What only production can check itself. */
export const PRODUCTION_CHECKS = ["live", "nodes"] as const satisfies readonly GateId[];

export const itemOf = (id: GateId, passed: boolean, detail: string): GateItem => ({
  id,
  label: LABELS[id],
  passed,
  detail,
});
export const UNCHECKED: readonly GateItem[] = (Object.keys(LABELS) as GateId[]).map((id) => itemOf(id, false, ""));

const commit = z.string().regex(/^[0-9a-f]{40}$/);
const provedSchema = z.object({
  passed: z.boolean(),
  detail: z.string().min(1),
  /** The commands in `ops_runs` that prove it. The command `evidence` writes them. */
  runs: z
    .array(z.object({ id: z.number().int(), commit, startedAt: z.iso.datetime(), finishedAt: z.iso.datetime() }))
    .optional(),
});
/** What was proved before the launch, and where everybody can read it. The command `gate-evidence` stores it. */
export const evidenceSchema = z.object({
  commit,
  items: z.object({
    rehearsal: provedSchema,
    live: provedSchema,
    contracts: provedSchema,
    review: provedSchema,
    backup: provedSchema,
  }),
});
export type Evidence = z.infer<typeof evidenceSchema>;
type EvidenceId = keyof Evidence["items"];
const EVIDENCE_KEY = "gate_evidence";

export async function storeEvidence({ database: { db } }: OpsContext, evidence: Evidence): Promise<void> {
  const value = evidenceSchema.parse(evidence);
  await db
    .insert(settings)
    .values({ key: EVIDENCE_KEY, value })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
}
async function readEvidence({ database: { db } }: OpsContext): Promise<Evidence | null> {
  const [row] = await db.select().from(settings).where(eq(settings.key, EVIDENCE_KEY));
  return row ? evidenceSchema.parse(row.value) : null;
}

/** What this environment has seen itself since the launch began. */
export interface Seen {
  /** Null until every suite has passed. */
  readonly testnet: string | null;
  readonly watch: string | null;
  /** From production. Null if it can't be asked, or hasn't checked anything yet. */
  readonly production: { readonly commit: string; readonly items: readonly GateItem[] } | null;
}

export async function gateItems(context: OpsContext, seen: Seen): Promise<GateItem[]> {
  const { APP_COMMIT } = context.env;
  const evidence = await readEvidence(context);
  const proved = (id: EvidenceId): GateItem => {
    if (!evidence) return itemOf(id, false, "Nothing is recorded about this yet");
    if (evidence.commit !== APP_COMMIT) return itemOf(id, false, "This was only proved for another version");
    const { passed, detail } = evidence.items[id];
    return itemOf(id, passed, detail);
  };
  const { production } = seen;
  const fromProduction = (id: (typeof PRODUCTION_CHECKS)[number]): GateItem => {
    if (!production) return itemOf(id, false, "Production hasn't checked this yet");
    if (production.commit !== APP_COMMIT) return itemOf(id, false, "Production runs another version");
    return production.items.find((item) => item.id === id) ?? itemOf(id, false, "Production is checking this");
  };
  const [first, again] = [proved("live"), fromProduction("live")];
  const licenses = licensesOf(context);
  return [
    proved("rehearsal"),
    // Once before the site opened, and now again with other tokens.
    first.passed ? { ...again, detail: `${first.detail}. ${again.detail}` } : first,
    itemOf("testnet", seen.testnet !== null, seen.testnet ?? "They haven't all passed yet"),
    proved("contracts"),
    proved("review"),
    itemOf("watch", seen.watch !== null, seen.watch ?? "The 24 hours aren't over yet"),
    fromProduction("nodes"),
    proved("backup"),
    itemOf("license", licenses.join() === "MIT", `The licenses of all their sources: ${licenses.join(", ")}`),
  ];
}

/** The licenses of everything that the three contracts are compiled from, as the compiler recorded them. */
function licensesOf({ env }: OpsContext): string[] {
  const found = ["KirealMath", "KirealLocks", "KirealReports"].flatMap((name) => {
    const { metadata } = z
      .object({ metadata: z.object({ sources: z.record(z.string(), z.object({ license: z.string().optional() })) }) })
      .parse(JSON.parse(readFileSync(`${env.CONTRACTS_DIR}/out/${name}.sol/${name}.json`, "utf8")));
    return Object.values(metadata.sources).map(({ license }) => license ?? "none");
  });
  return [...new Set(found)].sort();
}

/**
 * The block that both nodes are asked about is so far behind them: half a minute on mainnet. Neither of them has to have
 * the very newest ones, and every node still knows this one.
 */
const BEHIND = 300n;

/** Why the two nodes don't confirm each other right now, in words for the launch page. */
class Doubt extends Error {}

/** Whether production reads from two nodes that agree. If one of them doesn't answer now, that's no error, but a no. */
export async function checkNodes(context: OpsContext): Promise<GateItem> {
  try {
    return itemOf("nodes", true, await compareNodes(context));
  } catch (error) {
    if (!(error instanceof Doubt)) throw error;
    return itemOf("nodes", false, error.message);
  }
}
async function compareNodes({ env, chain, life, log }: OpsContext): Promise<string> {
  const nodes = [env.RPC_URLS_A[0], env.RPC_URLS_B?.[0]].flatMap((text) => {
    if (!text) return [];
    const url = new URL(text);
    // On the private chain, the two channels of the fault proxy stand for two providers.
    const owner = env.APP_ENV === "rehearsal" ? url.pathname : url.hostname.split(".").slice(-2).join(".");
    return [{ owner, client: createRpc([text]) }];
  });
  const [first, second] = nodes;
  if (!first || !second) throw new Doubt("There is only one");
  // Two nodes of the same provider could be wrong together.
  if (first.owner === second.owner) throw new Doubt("Both belong to the same provider");
  const askBoth = <T>(ask: (client: PublicClient) => Promise<T>) =>
    Promise.all(
      nodes.map(({ owner, client }) =>
        ask(client).catch((err) => {
          life.signal.throwIfAborted();
          log.warn({ err, node: owner }, "a node doesn't answer");
          throw new Doubt(`${owner} doesn't answer`);
        }),
      ),
    ) as Promise<[T, T]>;

  const ids = await askBoth((client) => client.getChainId());
  if (ids.some((id) => id !== chain.chainId)) throw new Doubt("One of them is on another network");
  const [one, two] = await askBoth((client) => client.getBlockNumber());
  const [slow, fast, apart] = one < two ? [first, second, two - one] : [second, first, one - two];
  if (apart > BEHIND) throw new Doubt(`${slow.owner} is ${apart} blocks behind ${fast.owner}`);
  const blockNumber = (slow === first ? one : two) - BEHIND;
  if (blockNumber < 0n) throw new Doubt(`The network doesn't have ${BEHIND} blocks yet`);
  const [mine, other] = await askBoth((client) => client.getBlock({ blockNumber }));
  const names = `${first.owner} and ${second.owner}`;
  if (mine.hash !== other.hash) throw new Doubt(`${names} don't agree on block ${blockNumber}`);
  return `${names} agree on block ${blockNumber}`;
}
