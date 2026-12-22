import { connect, migrate } from "@kireal/db";
import { round } from "@kireal/indexer/stream";
import { allStreams } from "@kireal/indexer/streams";
import type { Command } from "../context.ts";
import { contentsOf, finalBlock, STREAMS, type StreamName } from "../lib/index-contents.ts";

const earlier = (a: bigint, b: bigint) => (a < b ? a : b);

/**
 * Reads the whole chain into an empty database, with the migrations from the first one on, and compares the result with
 * what the indexer keeps. The indexer's own database is only read.
 */
export const indexRebuild: Command = async ({ env, log, life, chain, contracts, client, database }) => {
  const name = `rebuild_${Date.now()}`;
  await database.pool.query(`create database ${name}`);
  const url = new URL(env.DATABASE_URL);
  url.pathname = `/${name}`;
  const onError = (err: Error) => log.warn({ err }, "a connection to the copy broke");
  const copy = connect(url.href, { name: "ops index-rebuild", max: 5, onError });
  try {
    const migrations = await migrate(copy.pool);
    const started = Date.now();
    let reported = started;
    const compared = await Promise.all(
      allStreams(chain, contracts, client, env.RPC_URLS_A).map(async (stream) => {
        const report = (_: string, state: { next: bigint; safe: bigint }) => {
          if (Date.now() - reported < 30_000) return;
          reported = Date.now();
          log.info({ stream: stream.name, next: state.next, safe: state.safe }, "reading the chain again");
        };
        for (let last = "", more = true; more; ) {
          const result = await round(stream, { db: copy.db, client, signal: life.signal, report }, last);
          ({ more, seen: last } = result);
        }
        const stop = stream.name as StreamName;
        const ends = await Promise.all([finalBlock(database, stop), finalBlock(copy, stop)]);
        if (ends[0] === null || ends[1] === null) throw new Error(`The stream ${stop} has no cursor`);
        const before = earlier(ends[0], ends[1]);
        const [kept, rebuilt] = await Promise.all([contentsOf(database, stop, before), contentsOf(copy, stop, before)]);
        const same = JSON.stringify(kept) === JSON.stringify(rebuilt);
        log[same ? "info" : "error"]({ stream: stop, before, kept, rebuilt }, same ? "the same contents" : "different");
        return [stop, { same, before, kept, rebuilt }] as const;
      }),
    );
    const streams = Object.fromEntries(compared);
    return {
      passed: compared.length === STREAMS.length && compared.every(([, { same }]) => same),
      summary: { migrations, seconds: Math.round((Date.now() - started) / 1000), streams },
    };
  } finally {
    await copy.close();
    await database.pool.query(`drop database if exists ${name} with (force)`);
  }
};
