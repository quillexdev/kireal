import { type Connection, connect, migrate } from "@kireal/db";
import { NOTHING, round, type Stream, type StreamState } from "@kireal/indexer/stream";
import { allStreams } from "@kireal/indexer/streams";
import type { Command, OpsContext } from "../context.ts";
import { bytesOfIndex, contentsOf, finalBlock, STREAMS, type StreamName } from "../lib/index-contents.ts";
import { withSpareDatabase } from "../lib/spare-database.ts";

const earlier = (a: bigint, b: bigint) => (a < b ? a : b);

/**
 * Reads the whole chain into an empty database, with the migrations from the first one on, and compares the result with
 * what the indexer keeps. The indexer's own database is only read.
 */
export const indexRebuild: Command = async (context) => {
  const { chain, client, contracts, database, env, log } = context;
  const bytes = await bytesOfIndex(database);
  return withSpareDatabase(context, { prefix: "kireal_rebuild_", bytes }, async ({ url }) => {
    const copy = connect(url, {
      name: "ops index-rebuild",
      max: 5,
      onError: (err) => log.warn({ err }, "a connection to the copy broke"),
    });
    try {
      const migrations = await migrate(copy.pool);
      const started = Date.now();
      const streams = allStreams(chain, contracts, client, env.RPC_URLS_A);
      const compared = await Promise.all(streams.map((stream) => rebuild(stream, copy, context)));
      return {
        passed: compared.length === STREAMS.length && compared.every(({ same }) => same),
        summary: {
          migrations,
          seconds: Math.round((Date.now() - started) / 1000),
          streams: Object.fromEntries(compared.map(({ name, ...result }) => [name, result])),
        },
      };
    } finally {
      await copy.close();
    }
  });
};

/** Reads one stream from its first block into the copy, and compares both up to where both are final. */
async function rebuild(stream: Stream, copy: Connection, { client, database, env, life, log }: OpsContext) {
  const name = stream.name as StreamName;
  let reported = Date.now();
  const report = (_: string, { next, safe }: StreamState) => {
    if (Date.now() - reported < 30_000) return;
    reported = Date.now();
    log.info({ stream: name, next, safe }, "reading the chain again");
  };
  const options = { db: copy.db, client, signal: life.signal, report, volumeBytes: env.DATABASE_VOLUME_BYTES };
  for (let last = NOTHING, more = true; more; ) ({ more, seen: last } = await round(stream, options, last));
  const ends = await Promise.all([finalBlock(database, name), finalBlock(copy, name)]);
  if (ends[0] === null || ends[1] === null) throw new Error(`The stream ${name} has no cursor`);
  const before = earlier(ends[0], ends[1]);
  const [kept, rebuilt] = await Promise.all([contentsOf(database, name, before), contentsOf(copy, name, before)]);
  const same = JSON.stringify(kept) === JSON.stringify(rebuilt);
  log[same ? "info" : "error"]({ stream: name, before, kept, rebuilt }, same ? "the same contents" : "different");
  return { name, same, before, kept, rebuilt };
}
