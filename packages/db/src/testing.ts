import { randomBytes } from "node:crypto";
import pg from "pg";
import { type Connection, connect } from "./client.ts";
import { migrate } from "./migrate.ts";

export interface TestDatabase extends Connection {
  readonly url: string;
}

/** An empty database on the test server that nothing else uses. `close` removes it again. */
export async function createTestDatabase(server: string, { migrated = true } = {}): Promise<TestDatabase> {
  const name = `test_${randomBytes(6).toString("hex")}`;
  const admin = async (sql: string) => {
    const client = new pg.Client({ connectionString: server });
    await client.connect();
    await client.query(sql).finally(() => client.end());
  };
  await admin(`create database ${name}`);
  const url = new URL(server);
  url.pathname = `/${name}`;
  const connection = connect(url.href, { name: "test", max: 5 });
  if (migrated) await migrate(connection.pool);
  const close = async () => {
    await connection.close();
    await admin(`drop database ${name} with (force)`);
  };
  return { db: connection.db, pool: connection.pool, close, url: url.href };
}

declare module "vitest" {
  interface ProvidedContext {
    /** From scripts/test-postgres.mjs. */
    databaseUrl: string;
  }
}
