// Starts an empty Postgres server for the tests that need a real one, and removes it afterwards. To use another server,
// set TEST_DATABASE_URL to one where databases may be created.
import { execFileSync, spawn } from "node:child_process";
import { chownSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BIN = process.env.PG_BIN ?? "/usr/lib/postgresql/18/bin";

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer().once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

/** A new server with an empty database. `stop` ends it and removes everything that it has kept. */
export async function startPostgres() {
  // Postgres refuses to run as root, and that's what containers often use.
  const root = process.getuid?.() === 0;
  const id = (flag) => Number(execFileSync("id", [flag, "postgres"], { encoding: "utf8" }));
  const user = root ? { uid: id("-u"), gid: id("-g") } : {};
  const folder = mkdtempSync(join(tmpdir(), "kireal-postgres-"));
  if (root) chownSync(folder, user.uid, user.gid);
  const data = join(folder, "data");
  execFileSync(join(BIN, "initdb"), ["-D", data, "-U", "postgres", "-A", "trust", "-E", "UTF8", "--no-sync"], {
    ...user,
    stdio: "ignore",
  });
  const port = await freePort();
  const settings = {
    listen_addresses: "127.0.0.1",
    fsync: "off",
    max_connections: "200",
    // Each query stays in one process. On a full machine there's no room for more of them.
    max_parallel_workers_per_gather: "0",
  };
  const flags = Object.entries(settings).flatMap(([name, value]) => ["-c", `${name}=${value}`]);
  const server = spawn(join(BIN, "postgres"), ["-D", data, "-k", folder, "-p", String(port), ...flags], {
    ...user,
    stdio: "ignore",
  });
  for (let attempt = 1; ; attempt++) {
    try {
      execFileSync(join(BIN, "pg_isready"), ["-h", "127.0.0.1", "-p", String(port)], { stdio: "ignore" });
      break;
    } catch (error) {
      // On a busy machine this can take a while.
      if (attempt === 300) throw error;
      await new Promise((done) => setTimeout(done, 200));
    }
  }
  const stop = async () => {
    const ended = new Promise((done) => server.once("exit", done));
    if (server.exitCode === null && server.signalCode === null) {
      server.kill("SIGINT");
      await ended;
    }
    rmSync(folder, { recursive: true, force: true });
  };
  return { url: `postgresql://postgres@127.0.0.1:${port}/postgres`, stop };
}

export default async function setup(project) {
  if (process.env.TEST_DATABASE_URL) {
    project.provide("databaseUrl", process.env.TEST_DATABASE_URL);
    return;
  }
  const { url, stop } = await startPostgres();
  project.provide("databaseUrl", url);
  return stop;
}
