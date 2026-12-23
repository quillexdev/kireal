import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { connect } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import type { Address, Hex } from "@kireal/engine";
import {
  jobKey,
  migrateQueue,
  openQueue,
  REPORT_QUEUE,
  type ReportJob,
  type ReportOutcome,
} from "@kireal/service-shared/queue";
import { afterEach, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { backup, restoreTest } from "./backup.ts";
import { PASSWORD, type TestContext, testContext } from "./testing.ts";

/** How much room the volume has, each time that somebody asks. After these answers it's the real one again. */
const disk = vi.hoisted(() => ({ free: [] as number[] }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const statfs = async (path: string) => {
    const free = disk.free.shift();
    return free === undefined ? real.statfs(path) : { bavail: free, bsize: 1 };
  };
  return { ...real, statfs };
});

/** Rows in every table that has to come back, with values that a careless copy would change. */
const ROWS = `
  insert into tokens (address, symbol, name, decimals, created_block)
    select 'token ' || n, E'T\\t' || n, E'"Zoë"\\n\\\\N', 18, n from generate_series(1, 300) n;
  insert into v4_pools (id, currency0, currency1, fee, tick_spacing, hooks, block_number)
    select 'pool ' || n, 'a', 'b', 3000, 60, 'c', n from generate_series(1, 20000) n;
  insert into reports (hash, token, quote, block_number, block_time, snapshot_hash, snapshot_gzip, result_gzip,
      raw_bytes, sellable, face, exit_full, exit_full_known, chain_check, checks, meta)
    select 'report ' || n, 'token 1', 'ETH', n, n, 'snapshot', sha256(n::text::bytea), '\\x00ff0a', 3,
      2::numeric ^ 256 - n, 0, 1, true, 'match', '[{"a": 1.10}, null]', '{"b": "\\u00e9"}'
      from generate_series(1, 40) n;
  insert into locks (id, token, creator, beneficiary, total, start_at, cliff_at, duration, transferable, created_tx,
      created_block, created_at)
    select n, 'token 1', 'c', 'b', 1000, 1, 2, 3, true, 'tx', n, now() from generate_series(1, 30) n;
  insert into lock_events (tx_hash, log_index, lock_id, kind, account, amount, block_number, block_time)
    select 'tx ' || n, 0, n, 'created', 'b', null, n, now() from generate_series(1, 30) n;
  insert into anchors (tx_hash, log_index, report_hash, token, by_address, l2_block, first, block_number, block_time)
    select 'tx ' || n, 1, 'report ' || n, 'token 1', 'd', n, false, n, now() from generate_series(1, 20) n;
  insert into settings (key, value) values ('site_open', 'true'), ('hidden_locks', '[3, 4]');
  insert into chain_cursors (stream, first_block, next_block, head_block) values ('locks', 1, 20, 31);
`;
const COUNTS = {
  reports: 40,
  locks: 30,
  lock_events: 30,
  anchors: 20,
  tokens: 300,
  v4_pools: 20_000,
  settings: 2,
  chain_cursors: 1,
};
const BIN = process.env.PG_BIN ?? "/usr/lib/postgresql/18/bin";
const HOUR = 3_600_000;
/** For scripts that stand in for pg_dump: the file that they should write. */
const FILE = `for file; do case "$file" in --file=*) break;; esac; done; file=\${file#--file=}`;

let database: TestDatabase;
let test: TestContext;
beforeEach(async () => {
  vi.stubEnv("PATH", `${BIN}:${process.env.PATH}`);
  database = await createTestDatabase(inject("databaseUrl"));
  test = testContext(database);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  test.close();
  await database.close();
  disk.free = [];
});

/** Puts a script in the place of one of Postgres' programs, which the script itself can still call. */
function replace(program: "pg_dump" | "pg_restore", script: string): void {
  const folder = join(test.folder, "programs");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, program), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  vi.stubEnv("PATH", `${folder}:${process.env.PATH}`);
}
const backups = () => readdirSync(test.folder).filter((name) => name !== "programs");
const dumpIn = (name: unknown) => join(test.folder, String(name), "database.dump");
/** A folder that looks like a backup from that day of the month. */
function pretend(day: number, year = 2025): string {
  const name = `${year}01${String(day).padStart(2, "0")}T000000000Z`;
  mkdirSync(join(test.folder, name));
  writeFileSync(dumpIn(name), "a dump");
  return name;
}
/** Restored copies that are still on the server. */
async function copies(): Promise<string[]> {
  const { rows } = await database.pool.query<{ name: string }>(
    "select datname as name from pg_database where starts_with(datname, 'kireal_restore_')",
  );
  return rows.map(({ name }) => name);
}

describe("a backup", () => {
  it("holds everything as it was at one moment, and can be restored", async () => {
    await database.pool.query(ROWS);
    // The site goes on meanwhile.
    replace("pg_dump", `sleep 0.3; exec ${BIN}/pg_dump "$@"`);
    let working = true;
    const site = (async () => {
      for (let n = 0; working; n++) {
        await database.pool.query("insert into tokens (address) values ($1)", [`new token ${n}`]);
        await database.pool.query("update locks set released = released + 1");
      }
    })();
    const made = await backup(test.context);
    working = false;
    await site;

    const { name, bytes, rows } = made.summary;
    expect(made).toMatchObject({ passed: true, summary: { kept: 1 } });
    expect(name).toMatch(/^\d{8}T\d{9}Z$/);
    expect(backups()).toEqual([name]);
    expect(readdirSync(join(test.folder, String(name))).sort()).toEqual(["contents.json", "database.dump"]);
    expect(statSync(dumpIn(name)).size).toBe(bytes);
    const { tokens, ...others } = rows as typeof COUNTS;
    expect({ ...others, tokens: 300 }).toEqual(COUNTS);
    const now = await database.pool.query<{ n: number }>("select count(*)::integer as n from tokens");
    expect(now.rows[0]?.n).toBeGreaterThan(tokens);

    expect(await restoreTest(test.context)).toEqual({
      passed: true,
      summary: { name, seconds: expect.any(Number), rows, different: [] },
    });
    expect(await copies()).toEqual([]);
    expect([await test.raised(), test.lines]).toEqual([[], []]);
  });

  it("works for an empty database", async () => {
    await backup(test.context);
    const { passed, summary } = await restoreTest(test.context);
    expect(passed).toBe(true);
    expect(Object.values(summary.rows as typeof COUNTS)).toEqual(Array(8).fill(0));
  });

  it("leaves old jobs behind, and the restored queue takes new ones", async ({ onTestFinished }) => {
    const options = { name: "test", log: test.context.log };
    const job: ReportJob = { token: `0x${"ab".repeat(20)}` as Address, quote: "ETH" };
    const send = (queue: Awaited<ReturnType<typeof openQueue>>) =>
      queue.send(REPORT_QUEUE, job, { singletonKey: jobKey(job) });
    await migrateQueue(database.url, options);
    const old = await openQueue(database.url, { ...options, role: "send" });
    expect(await send(old)).not.toBeNull();
    await old.stop({ graceful: false });
    const { summary } = await backup(test.context);
    expect((await restoreTest(test.context)).passed).toBe(true);

    const copy = await createTestDatabase(inject("databaseUrl"), { migrated: false });
    const restore = ["--exit-on-error", `--dbname=${copy.url}`, dumpIn(summary.name)];
    await promisify(execFile)("pg_restore", restore);
    // The next deployment of the API does this.
    await migrateQueue(copy.url, options);
    const queue = await openQueue(copy.url, { ...options, role: "work" });
    onTestFinished(async () => {
      await queue.stop({ graceful: false });
      await copy.close();
    });
    expect(await queue.findJobs(REPORT_QUEUE)).toEqual([]);
    // There is never more than one job for a report, so the old one would have been in the way.
    const id = await send(queue);
    expect(id).not.toBeNull();
    const hash = `0x${"cd".repeat(32)}` as Hex;
    await queue.work<ReportJob, ReportOutcome>(REPORT_QUEUE, { pollingIntervalSeconds: 1 }, async () => ({ hash }));
    await vi.waitFor(
      async () =>
        expect(await queue.findJobs(REPORT_QUEUE, { where: { id: String(id) } })).toMatchObject([
          { state: "completed", output: { hash } },
        ]),
      { timeout: 20_000, interval: 50 },
    );
    expect(test.lines).toEqual([]);
  });

  it("shows nobody how to reach the database", async () => {
    vi.stubEnv("DEPLOYER_KEY", "the key of a wallet");
    for (const program of ["pg_dump", "pg_restore"] as const) {
      const seen = join(test.folder, "programs", `${program}.seen`);
      replace(program, `printf '%s\\n' "$@" >> ${seen}; env >> ${seen}.env; exec ${BIN}/${program} "$@"`);
    }
    await backup(test.context);
    await restoreTest(test.context);
    const { port } = new URL(database.url);
    for (const program of ["pg_dump", "pg_restore"]) {
      const seen = join(test.folder, "programs", `${program}.seen`);
      const args = readFileSync(seen, "utf8");
      for (const secret of [PASSWORD, "127.0.0.1", port, "postgresql:"]) expect(args).not.toContain(secret);
      const env = readFileSync(`${seen}.env`, "utf8");
      expect(env).toContain(`PGPASSWORD=${PASSWORD}`);
      expect(env).not.toContain("the key of a wallet");
    }
    expect(test.lines).toEqual([]);
  });
});

describe("the backups on the volume", () => {
  it("are the newest seven", async () => {
    const old = Array.from({ length: 9 }, (_, i) => pretend(i + 1));
    const { summary } = await backup(test.context);
    expect(summary.kept).toBe(7);
    expect(backups()).toEqual([...old.slice(3), summary.name]);
  });

  it("always include the one that was just made, even if the clock was wrong before", async () => {
    const future = Array.from({ length: 8 }, (_, i) => pretend(i + 1, 2099));
    const { summary } = await backup(test.context);
    expect(summary.kept).toBe(7);
    expect(backups()).toEqual([summary.name, ...future.slice(2)]);
  });

  it("make room for a new one if they're large, but the newest one stays", async () => {
    const old = [1, 2, 3, 4].map((day) => pretend(day));
    // Each one has six bytes, so a new one may need nine.
    disk.free = [3, 8, 14];
    const { summary } = await backup(test.context);
    expect(backups()).toEqual([...old.slice(2), summary.name]);
    expect(test.lines).toHaveLength(2);
    expect(test.lines[0]).toContain("removed a backup early, because the volume is full");

    disk.free = [0, 0, 0, 0];
    const next = await backup(test.context);
    expect(backups()).toEqual([summary.name, next.summary.name]);
  });

  it("don't include what a killed process has left behind", async () => {
    const [left, busy] = [`${pretend(1)}.unfinished`, `${pretend(2)}.unfinished`];
    for (const name of [left, busy]) mkdirSync(join(test.folder, name));
    const before = (Date.now() - 2 * HOUR) / 1_000;
    utimesSync(join(test.folder, left), before, before);
    const { summary } = await backup(test.context);
    expect(backups()).toEqual(["20250101T000000000Z", "20250102T000000000Z", busy, summary.name]);
  });
});

describe("a backup that fails", () => {
  it("raises an alarm that says why, but not where the database is", async () => {
    const old = pretend(1);
    const said = "connection to server at 127.0.0.1 failed for postgres";
    replace("pg_dump", `${FILE}; echo half > $file; echo "${said}, ${PASSWORD}" >&2; exit 1`);
    const message = "pg_dump ended with 1: connection to server at [removed] failed for postgres, [removed]";
    await expect(backup(test.context)).rejects.toThrow(message);
    expect(await test.raised()).toEqual([{ name: "BACKUP_FAILED", times: 1, detail: { job: "backup", message } }]);
    expect(test.lines.join()).not.toContain(PASSWORD);
    expect(backups()).toEqual([old]);
  });

  it("is one that can't be read again, or that isn't complete", async () => {
    replace("pg_dump", `${BIN}/pg_dump "$@" --exclude-table-data=locks --exclude-table=settings`);
    await expect(backup(test.context)).rejects.toThrow("The backup has no locks, settings");
    replace("pg_dump", `${FILE}; echo rubbish > $file`);
    await expect(backup(test.context)).rejects.toThrow("pg_restore ended with 1: pg_restore: error:");
    replace("pg_dump", "exit 0");
    await expect(backup(test.context)).rejects.toThrow("pg_restore ended with 1: pg_restore: error:");
    vi.stubEnv("PATH", "/nowhere");
    await expect(backup(test.context)).rejects.toThrow("spawn pg_dump ENOENT");
    expect(backups()).toEqual([]);
    expect(await test.raised()).toMatchObject([{ name: "BACKUP_FAILED", times: 4 }]);
  });

  it("is no failure if the process has to stop", async () => {
    replace("pg_dump", `touch ${join(test.folder, "programs", "begun")}; exec sleep 60`);
    const started = Date.now();
    const made = backup(test.context);
    made.catch(() => {});
    await vi.waitFor(() => expect(existsSync(join(test.folder, "programs", "begun"))).toBe(true), 10_000);
    expect(backups()).toEqual([expect.stringMatching(/\.unfinished$/)]);
    await test.stop();
    await expect(made).rejects.toThrow("aborted");
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(backups()).toEqual([]);
    expect(await test.raised()).toEqual([]);
  });
});

describe("the restore test", () => {
  it("fails if a table isn't what it was, and says which one", async () => {
    await database.pool.query(ROWS);
    const { summary } = await backup(test.context);
    const file = join(test.folder, String(summary.name), "contents.json");
    const contents = JSON.parse(readFileSync(file, "utf8"));
    const { locks, settings } = contents.tables;
    contents.tables.locks = { ...locks, hash: "1" };
    contents.tables.settings = { ...settings, rows: 3 };
    writeFileSync(file, JSON.stringify(contents));
    expect(await restoreTest(test.context)).toMatchObject({
      passed: false,
      summary: {
        rows: COUNTS,
        different: [
          { table: "locks", expected: { rows: 30, hash: "1" }, restored: locks },
          { table: "settings", expected: { rows: 3 }, restored: settings },
        ],
      },
    });
    expect(await copies()).toEqual([]);
    const message = `The copy of the backup ${summary.name} differs in locks, settings`;
    expect(await test.raised()).toEqual([
      { name: "BACKUP_FAILED", times: 1, detail: { job: "restore-test", message } },
    ]);
  });

  it("uses the newest backup, and removes its copy even if that can't be restored", async () => {
    await database.pool.query(ROWS);
    const { summary } = await backup(test.context);
    pretend(1);
    expect((await restoreTest(test.context)).summary.name).toBe(summary.name);
    truncateSync(dumpIn(summary.name), 50_000);
    expect(await test.raised()).toEqual([]);
    await expect(restoreTest(test.context)).rejects.toThrow("pg_restore ended with 1: pg_restore: error:");
    expect(await copies()).toEqual([]);
    expect(await test.raised()).toMatchObject([{ name: "BACKUP_FAILED", times: 1, detail: { job: "restore-test" } }]);
  });

  it("removes copies that a killed process has left, but not one that is in use", async () => {
    await backup(test.context);
    const [left, busy] = ["kireal_restore_left", 'kireal_restore_"busy"'];
    for (const name of [left, busy]) await database.pool.query(`create database "${name.replaceAll('"', '""')}"`);
    const url = new URL(database.url);
    url.pathname = `/${encodeURIComponent(busy)}`;
    const user = connect(url.href, { name: "somebody else" });
    await user.pool.query("select 1");
    expect((await restoreTest(test.context)).passed).toBe(true);
    expect(await copies()).toEqual([busy]);
    await user.close();
    await vi.waitFor(async () => {
      await restoreTest(test.context);
      expect(await copies()).toEqual([]);
    }, 10_000);
  });

  it("fails without doing anything if there is no backup, or no room for a copy", async () => {
    await expect(restoreTest(test.context)).rejects.toThrow("There is no backup yet");
    const nowhere = testContext(database, { BACKUP_DIR: join(test.folder, "nowhere") });
    await expect(restoreTest(nowhere.context)).rejects.toThrow("There is no backup yet");
    nowhere.close();

    await backup(test.context);
    replace("pg_restore", "echo nobody may call this >&2; exit 1");
    const full = { ...test.context, env: { ...test.context.env, DATABASE_VOLUME_BYTES: 10_000_000 } };
    const noRoom = /^The database's volume has no room for a copy of \d+ MB, because \d+ MB of its 10 MB are used$/;
    await expect(restoreTest(full)).rejects.toThrow(noRoom);
    expect(await copies()).toEqual([]);
    // A backup that nobody has tried is as uncertain as one that failed, so people hear about that too.
    expect(await test.raised()).toEqual([
      {
        ...{ name: "BACKUP_FAILED", times: 3 },
        detail: { job: "restore-test", message: expect.stringMatching(noRoom) },
      },
    ]);
  });

  it("removes its copy before the process stops", async () => {
    await backup(test.context);
    replace("pg_restore", `touch ${join(test.folder, "programs", "begun")}; exec sleep 60`);
    const restored = restoreTest(test.context);
    restored.catch(() => {});
    await vi.waitFor(() => expect(existsSync(join(test.folder, "programs", "begun"))).toBe(true), 10_000);
    expect(await copies()).toHaveLength(1);
    await test.stop();
    expect(await copies()).toEqual([]);
    await expect(restored).rejects.toThrow("aborted");
    expect(await test.raised()).toEqual([]);
  });
});
