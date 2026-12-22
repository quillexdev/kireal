import { createRpc, findV4Pools, MAINNET, type QuoteAsset } from "@kireal/chain";
import { type Address, KirealError } from "@kireal/engine";
import { engineA } from "@kireal/reporter/engine-a";
import { engineB } from "@kireal/reporter/engine-b";
import { makeReport, type PipelineOptions } from "@kireal/reporter/pipeline";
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

/**
 * try-reports <token:quote...>: makes reports about mainnet tokens with the reporter's own code, but without a database.
 * It finds v4 pools in the chain's events instead. It passes if no report differs from Uniswap's quoters.
 */
export async function tryReports(args: readonly string[]): Promise<boolean> {
  const env = vars.parse(process.env);
  const a = createRpc(env.RPC_URLS_A);
  const log = createLog({ service: "try-reports", env: "mainnet", commit: "", level: "warn" });
  const options: PipelineOptions = {
    chain: MAINNET,
    a,
    b: createRpc(env.RPC_URLS_B),
    known: async ({ token, quote }, block) => ({
      v4Pools: await findV4Pools(a, MAINNET, token, quote, block),
      locks: null,
      percent: 100,
    }),
    engines: { a: engineA(new URL(`file://${env.ENGINE_WORKER}`)), b: engineB(env.ENGINE_PROGRAM) },
    versions: { a: "", b: release.version, level: release.level as "rust" },
    log,
  };
  let passed = true;
  for (const arg of args) {
    const [token, quote = "ETH"] = arg.toLowerCase().split(":");
    const request = { token: token as Address, quote: quote.toUpperCase() as QuoteAsset };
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
}
