import { readFile } from "node:fs/promises";
import { createRpc, findV4Pools, LogReader, MAINNET, type V4Pool, type V4PoolKey, v4PoolId } from "@kireal/chain";
import { KirealError } from "@kireal/engine";
import { engineA } from "@kireal/reporter/engine-a";
import { engineB } from "@kireal/reporter/engine-b";
import { makeReport, type PipelineOptions, type ReportRequest } from "@kireal/reporter/pipeline";
import { variable } from "@kireal/service-shared/env";
import { createLog } from "@kireal/service-shared/log";
import { z } from "zod";
import release from "../../../../engine/release.json" with { type: "json" };

const vars = z.object({
  RPC_URLS_A: variable.urls,
  RPC_URLS_B: variable.urls,
  /** The released program, and engine A's worker. */
  ENGINE_PROGRAM: z.string(),
  ENGINE_WORKER: z.string(),
});

/** One token of the file. Without its v4 pools, they're looked up in the chain's events, which takes a while. */
interface Case extends ReportRequest {
  readonly pools?: readonly V4PoolKey[];
}

/**
 * try-reports <file>: makes reports about mainnet tokens with the reporter's own code, but without a database. The file
 * lists the tokens. It passes if no report differs from Uniswap's quoters.
 */
export async function tryReports([file]: readonly string[]): Promise<boolean> {
  const env = vars.parse(process.env);
  const cases: Case[] = JSON.parse(await readFile(file ?? "", "utf8"));
  const log = createLog({ service: "try-reports", env: "mainnet", commit: "", level: "warn" });
  const pools = new Map<string, readonly V4Pool[]>();
  const nameOf = ({ token, quote }: ReportRequest) => `${token}:${quote}`;
  const options: PipelineOptions = {
    chain: MAINNET,
    a: createRpc(env.RPC_URLS_A),
    b: createRpc(env.RPC_URLS_B),
    known: async (request, block) => ({
      v4Pools: pools.get(nameOf(request)) ?? [],
      locks: null,
      indexedTo: block,
      percent: 100,
    }),
    engines: { a: engineA(new URL(`file://${env.ENGINE_WORKER}`)), b: engineB(env.ENGINE_PROGRAM) },
    versions: { a: "", b: release.version, level: release.level as "rust" },
    log,
  };
  let passed = true;
  for (const { pools: given, ...request } of cases) {
    pools.set(nameOf(request), given?.map((pool) => ({ ...pool, id: v4PoolId(pool) })) ?? (await search(request)));
    const started = performance.now();
    try {
      const { check, data, meta, snapshot, snapshotFile } = await makeReport(options, request);
      if (check.status === "differs") passed = false;
      const legs = check.legs.filter((leg) => leg.result !== "match");
      const { symbol, sources, skippedCounts, v2, requests, ms } = meta;
      console.log(
        JSON.stringify({
          symbol,
          quote: request.quote,
          check: check.status,
          legs: check.legs.length,
          other: legs.slice(0, 5).map((leg) => ({ ...leg, quoted: String(leg.quoted) })),
          pools: snapshot.pools.map((p) => `${p.kind} fee ${p.fee} spacing ${p.spacing}, ${p.ticks.length} ticks`),
          hooked: snapshot.hooked.map((h) => `${h.quotes.size} quotes`),
          exit: `${data.sizes.at(-1)?.best.source} ${data.sizes.at(-1)?.best.out} of ${data.face}`,
          sources,
          skippedCounts,
          v2: v2 !== null,
          bytes: snapshotFile.length,
          requests,
          ms,
        }),
      );
    } catch (error) {
      const known = error instanceof KirealError ? error : null;
      if (known === null || !["NO_POOLS", "NOTHING_SELLABLE"].includes(known.code)) passed = false;
      const cause = known?.cause instanceof Error ? known.cause.message.slice(0, 600) : undefined;
      const ms = Math.round(performance.now() - started);
      console.log(
        JSON.stringify({ quote: request.quote, code: known?.code ?? String(error), ...known?.detail, cause, ms }),
      );
    }
  }
  return passed;

  async function search({ token, quote }: ReportRequest): Promise<readonly V4Pool[]> {
    const started = performance.now();
    const reader = new LogReader(env.RPC_URLS_A, { startRange: 10_000_000n, maxRange: 10_000_000n });
    const head = await options.a.getBlockNumber();
    const found = await findV4Pools(reader, MAINNET, token, quote, head, AbortSignal.timeout(300_000));
    console.log(`${found.length} v4 pools found in ${Math.round(performance.now() - started)} ms`);
    return found;
  }
}
