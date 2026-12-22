import { createRpc, isNodeTrouble } from "@kireal/chain";
import { connect, waitForSchema } from "@kireal/db";
import { type ApiCode, isApiCode, KirealError } from "@kireal/engine";
import { Alarms } from "@kireal/service-shared/alarms";
import { ContractWatch } from "@kireal/service-shared/contracts";
import { chainVars, readChain, secondSourceVars, variable } from "@kireal/service-shared/env";
import { serveHealth } from "@kireal/service-shared/health";
import { beat } from "@kireal/service-shared/heartbeat";
import { openQueue, REPORT_QUEUE, type ReportJob, type ReportOutcome } from "@kireal/service-shared/queue";
import { OWN_FAILURES } from "@kireal/service-shared/report";
import { sleep } from "@kireal/service-shared/shutdown";
import { assertChain, start, waitForChain } from "@kireal/service-shared/start";
import { VERSION } from "@kireal/service-shared/version";
import { z } from "zod";
import release from "../../../engine/release.json" with { type: "json" };
import { engineA } from "./engine-a.ts";
import { engineB } from "./engine-b.ts";
import { readKnown } from "./known.ts";
import { makeReport, type PipelineOptions } from "./pipeline.ts";
import { EngineHashError, testEngines } from "./self-test.ts";
import { hourlyRates, stalledStreams, storeFailure, storeReport, storeStage } from "./store.ts";

const vars = {
  ...chainVars,
  ...secondSourceVars,
  ENGINE_SHA256: z.string().regex(/^[0-9a-f]{64}$/),
  ENGINE_PROGRAM: z.string().default("/app/engine/kireal_engine"),
  ENGINE_VECTORS: z.string().default("/app/engine/vectors"),
  /** Reports that are made at the same time (docs/06 section 4). */
  REPORT_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(4),
  ALERT_WEBHOOK_URL: variable.url.optional(),
};
/** Rates mean nothing for a handful of reports. */
const ENOUGH = 20;

await start("reporter", vars, async ({ env, log, life }) => {
  const { config, contracts } = readChain(env);
  const { signal } = life;
  const { db, pool, close } = connect(env.DATABASE_URL, {
    name: "reporter",
    max: env.REPORT_CONCURRENCY + 3,
    onError: (err) => log.warn({ err }, "a database connection broke"),
  });
  life.onExit("database", close);
  const a = createRpc(env.RPC_URLS_A);
  const b = env.RPC_URLS_B ? createRpc(env.RPC_URLS_B) : null;
  const alarms = new Alarms(env.APP_ENV, log, env.ALERT_WEBHOOK_URL);

  let started = false;
  const health = await serveHealth(env.PORT, {
    database: () => pool.query("select 1").then(() => true),
    rpc: () => a.getChainId().then((id) => id === config.chainId),
    started: () => started,
  });
  life.onExit("health", () => health.close());

  const engines = {
    a: engineA(new URL("./engine-a.worker.js", import.meta.url)),
    b: engineB(env.ENGINE_PROGRAM),
  };
  const paths = { program: env.ENGINE_PROGRAM, vectors: env.ENGINE_VECTORS };
  const tested = await testEngines(engines, paths, env.ENGINE_SHA256).catch((error) => {
    if (error instanceof EngineHashError) alarms.raise("ENGINE_HASH", { message: error.message });
    throw error;
  });
  log.info(tested, "both engines passed their own test");

  await waitForChain(a, config.chainId, "RPC_URLS_A", { log, signal });
  if (b) {
    await assertChain(b, config.chainId, "RPC_URLS_B").catch((err) => {
      if (!isNodeTrouble(err)) throw err;
      // Reports are made without the second source too, and say so.
      log.warn({ err }, "the second source doesn't answer");
    });
  }
  await waitForSchema(pool, { signal });
  const watch = new ContractWatch(a, contracts, log);
  await watch.check();

  const options: PipelineOptions = {
    chain: config,
    a,
    b,
    known: (request, block) => readKnown(db, config, watch.ready ? contracts.locks : null, request, block),
    engines,
    versions: { a: VERSION, b: release.version, level: release.level as "rust" },
    log,
  };
  const make = async (id: string, request: ReportJob): Promise<ReportOutcome> => {
    const jobLog = log.child({ jobId: id, ...request });
    // Written one after another, so that an older stage can't replace a newer one.
    let stages = Promise.resolve();
    try {
      const report = await makeReport({ ...options, log: jobLog }, request, (stage, block) => {
        stages = stages
          .then(() => storeStage(db, id, stage, block))
          .catch((err) => jobLog.warn({ err }, "couldn't write the stage"));
      });
      await storeReport(db, request, report);
      const { hash, check, meta, snapshot } = report;
      const { sources, requests, ms } = meta;
      jobLog.info({ reportHash: hash, block: snapshot.block, check: check.status, sources, requests, ms }, "report");
      if (check.status === "differs") alarms.raise("CHECK_DIFFERS", { reportHash: hash, token: request.token });
      return { hash };
    } catch (error) {
      if (!(error instanceof KirealError) || !isApiCode(error.code)) throw error;
      const { code, detail } = error as KirealError & { code: ApiCode };
      jobLog[OWN_FAILURES.includes(code) ? "error" : "info"]({ code, detail, err: error.cause }, "no report");
      if (code === "ENGINES_DISAGREE") alarms.raise(code, { ...request, ...detail });
      await storeFailure(db, request, error);
      return { error: { code, detail } };
    } finally {
      await stages;
    }
  };

  const queue = await openQueue(env.DATABASE_URL, { name: "reporter", log, max: 4, role: "work" });
  // Takes no more jobs, and gives those that are running time to finish. What doesn't finish is made again.
  life.onExit("queue", () => queue.stop({ graceful: true, timeout: 20_000 }));
  await queue.work<ReportJob, ReportOutcome>(
    REPORT_QUEUE,
    { localConcurrency: env.REPORT_CONCURRENCY, pollingIntervalSeconds: 1, notifyPollingIntervalSeconds: 5 },
    async ([job]) => {
      if (!job) throw new Error("The queue sent no job");
      return make(job.id, job.data);
    },
  );
  started = true;
  log.info({ sources: b ? 2 : 1, concurrency: env.REPORT_CONCURRENCY }, "waiting for requests");

  const lookForTrouble = async () => {
    const [rates, stalled] = await Promise.all([hourlyRates(db), stalledStreams(db)]);
    if (stalled.length > 0) alarms.raise("INDEXER_LAG", { streams: stalled.join(" ") });
    if (rates.attempts < ENOUGH) return;
    if (rates.failed > rates.attempts * 0.2) alarms.raise("REPORT_FAILURES", { ...rates });
    if (rates.disagreed > rates.attempts * 0.05) alarms.raise("SOURCES_DISAGREE", { ...rates });
  };
  const keepLooking = async () => {
    while (!signal.aborted) {
      await sleep(5 * 60_000, signal);
      if (!signal.aborted) await lookForTrouble().catch((err) => log.warn({ err }, "couldn't look for trouble"));
    }
  };
  await Promise.all([
    watch.watch(signal, 15_000),
    beat(db, "reporter", () => ({ sources: b ? 2 : 1, alarms: alarms.raised }), log, signal),
    keepLooking(),
  ]);
});
