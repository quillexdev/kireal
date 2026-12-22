// Railway runs this before every deployment of the API. If it fails, the old version keeps running.
import { connect, migrate, SCHEMA_VERSION } from "@kireal/db";
import { EnvError, readEnv, serviceVars } from "@kireal/service-shared/env";
import { createLog } from "@kireal/service-shared/log";
import { migrateQueue } from "@kireal/service-shared/queue";

const { APP_ENV, APP_COMMIT, DATABASE_URL } = serviceVars;
try {
  const env = readEnv({ APP_ENV, APP_COMMIT, DATABASE_URL });
  const log = createLog({ service: "migrate", env: env.APP_ENV, commit: env.APP_COMMIT });
  const { pool, close } = connect(env.DATABASE_URL, { name: "migrate", max: 1, timeoutMs: 15 * 60_000 });
  try {
    const applied = await migrate(pool);
    await migrateQueue(env.DATABASE_URL, { name: "migrate", log, max: 1 });
    log.info({ applied, version: SCHEMA_VERSION }, applied.length > 0 ? "migrated" : "already up to date");
  } catch (err) {
    log.fatal({ err }, "the migration failed");
    process.exitCode = 1;
  } finally {
    await close();
  }
} catch (error) {
  if (!(error instanceof EnvError)) throw error;
  console.error(JSON.stringify({ level: "fatal", service: "migrate", msg: error.message }));
  process.exitCode = 1;
}
