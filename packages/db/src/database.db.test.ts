import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { holdLock } from "./lock.ts";
import { MIGRATIONS, migrate, SCHEMA_VERSION, schemaVersion, waitForSchema } from "./migrate.ts";
import * as schema from "./schema.ts";
import { createTestDatabase, type TestDatabase } from "./testing.ts";

const server = inject("databaseUrl");
const { signal } = new AbortController();

describe("migrations", () => {
  let database: TestDatabase;
  beforeAll(async () => {
    database = await createTestDatabase(server, { migrated: false });
  });
  afterAll(() => database.close());

  it("go from nothing to the current version, even when two processes start at once", async () => {
    const { pool } = database;
    expect(await schemaVersion(pool)).toBe(0);
    await expect(waitForSchema(pool, { signal, timeoutMs: 1 })).rejects.toThrow("is at version 0");
    const [a, b] = await Promise.all([migrate(pool), migrate(pool)]);
    expect([...a, ...b].sort()).toEqual(MIGRATIONS.map((m) => m.version));
    expect(await schemaVersion(pool)).toBe(SCHEMA_VERSION);
    expect(await migrate(pool)).toEqual([]);
    await waitForSchema(pool, { signal, timeoutMs: 1 });
  });

  it("refuse to continue if an applied file was changed", async () => {
    const { pool } = database;
    await pool.query("update schema_migrations set sha256 = 'other' where version = 1");
    await expect(migrate(pool)).rejects.toThrow("Migration 1 was changed");
  });
});

describe("schema", () => {
  it("has the same columns in TypeScript as in the database", async () => {
    const database = await createTestDatabase(server);
    const { rows } = await database.pool.query<{ t: string; c: string; type: string; nullable: string }>(
      `select table_name t, column_name c, udt_name || coalesce('(' || numeric_precision::text || ',' || numeric_scale::text || ')', '') as type,
              is_nullable nullable
       from information_schema.columns where table_schema = 'public' and table_name <> 'schema_migrations'`,
    );
    const actual = rows.map((r) => `${r.t}.${r.c} ${r.type.replace(/^(int\d|float\d).*/, "$1")} ${r.nullable}`).sort();
    const types: Record<string, string> = {
      bigint: "int8",
      bigserial: "int8",
      integer: "int4",
      boolean: "bool",
      "timestamp with time zone": "timestamptz",
      "numeric(78, 0)": "numeric(78,0)",
      "numeric(78)": "numeric(78,0)",
    };
    const expected = Object.values(schema)
      .filter((item) => item instanceof PgTable)
      .flatMap((table) => {
        const { name, columns } = getTableConfig(table);
        return columns.map((c) => {
          const type = c.getSQLType();
          return `${name}.${c.name} ${types[type] ?? type} ${c.notNull ? "NO" : "YES"}`;
        });
      })
      .sort();
    await database.close();
    expect(actual).toEqual(expected);
  });

  it("keeps the largest amounts and raw bytes exact", async () => {
    const database = await createTestDatabase(server);
    const largest = 2n ** 256n - 1n;
    const bytes = new Uint8Array([0, 10, 255, 128]);
    const row = {
      hash: `0x${"ab".repeat(32)}`,
      token: `0x${"01".repeat(20)}`,
      quote: "ETH",
      blockNumber: 144_000_000n,
      blockTime: 1_790_000_000,
      snapshotHash: `0x${"cd".repeat(32)}`,
      snapshotGzip: bytes,
      resultGzip: bytes.subarray(1, 3),
      rawBytes: 4,
      sellable: largest,
      face: 0n,
      exitFull: largest,
      exitFullKnown: true,
      chainCheck: "match",
      checks: [],
      meta: {},
    } as const satisfies typeof schema.reports.$inferInsert;
    await database.db.insert(schema.reports).values(row);
    const [stored] = await database.db.select().from(schema.reports);
    await database.close();
    expect(stored).toMatchObject({ ...row, resultGzip: new Uint8Array([10, 255]) });
  });
});

describe("advisory lock", () => {
  it("lets the second process wait until the first one is done", async () => {
    const database = await createTestDatabase(server);
    const options = { signal, onLost: () => {}, retryMs: 20 };
    const first = await holdLock(database.url, 1, options);
    let second = false;
    const waiting = holdLock(database.url, 1, options).then((lock) => {
      second = true;
      return lock;
    });
    await new Promise((done) => setTimeout(done, 200));
    expect(second).toBe(false);
    await first.release();
    await (await waiting).release();
    await database.close();
  });

  it("stops waiting when the process ends, and reports a lost connection", async () => {
    const database = await createTestDatabase(server);
    let lost: Error | undefined;
    const lock = await holdLock(database.url, 2, {
      signal,
      onLost: (error) => {
        lost = error;
      },
    });
    const ending = new AbortController();
    const waiting = holdLock(database.url, 2, { signal: ending.signal, onLost: () => {}, retryMs: 20 });
    ending.abort(new Error("the end"));
    await expect(waiting).rejects.toThrow("the end");
    await database.pool.query("select pg_terminate_backend(pid) from pg_locks where locktype = 'advisory'");
    await expect.poll(() => lost).toBeInstanceOf(Error);
    await lock.release();
    await database.close();
  });
});
