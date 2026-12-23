// Loses the database of a temporary system, and brings it back the way the runbook in docs/14 section 2 says. Before it,
// the system needs reports, locks and a backup, and then something that the backup doesn't know:
//   node scripts/wb.mjs --timeout 600 "node scripts/system.mjs --no-site 'ops acceptance reports:R1,R11 locks:L1' \
//     'ops backup' 'ops acceptance reports:R2 locks:L1,L3' 'node scripts/try-restore.mjs' 'ops lock-audit' \
//     'ops recompute-audit' 'ops acceptance reports:R1 locks:L3'"
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

const { API_URL, DATABASE_URL, DATA_DIR, RPC_URL } = process.env;
if (!API_URL || !DATABASE_URL || !DATA_DIR || !RPC_URL) throw new Error("This only runs inside scripts/system.mjs");
/** What only the database knows, and what the indexer can also read from the chain. */
const ONLY_HERE = ["reports", "settings"];
const ON_CHAIN = ["locks", "lock_events", "anchors", "v4_pools"];

const started = Date.now();
const say = (text) => console.log(`${((Date.now() - started) / 1_000).toFixed(1).padStart(6)} s  ${text}`);
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** Asks scripts/system.mjs for something that the owner would do in Railway, such as "stop-api". */
async function hand(what) {
  const answer = join(DATA_DIR, `hand-${what}`);
  rmSync(answer, { force: true });
  console.log(JSON.stringify({ msg: "needs a hand", hand: what }));
  for (const end = Date.now() + 90_000; !existsSync(answer); await pause(100)) {
    if (Date.now() > end) throw new Error(`Nobody could do this: ${what}`);
  }
}
async function query(url, sql) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query(sql)).rows;
  } finally {
    await client.end();
  }
}
/** How many rows each table has, and a hash of all of them, the same as in a backup's list of contents. */
async function contentsOf(tables) {
  const contents = {};
  for (const table of tables) {
    const hash = "coalesce(sum(hashtextextended(t::text, 0)::numeric), 0)::text";
    [contents[table]] = await query(DATABASE_URL, `select count(*)::integer as rows, ${hash} as hash from ${table} t`);
  }
  return contents;
}
/** Waits until the indexer has read everything up to the newest block of this moment. */
async function untilIndexed() {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] });
  const answer = await fetch(RPC_URL, { method: "POST", headers: { "content-type": "application/json" }, body });
  const newest = Number((await answer.json()).result);
  for (const end = Date.now() + 90_000; ; await pause(250)) {
    const cursors = await query(DATABASE_URL, "select stream, head_block::float as head from chain_cursors");
    const late = cursors.filter(({ head }) => head < newest);
    if (cursors.length > 0 && late.length === 0) return;
    if (Date.now() > end) throw new Error(`The index stays behind block ${newest}: ${JSON.stringify(cursors)}`);
  }
}
const ask = async (path) => {
  const response = await fetch(new URL(`/v1${path}`, API_URL));
  if (!response.ok) throw new Error(`${path} answers with ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const backups = join(DATA_DIR, "backups");
const newest = readdirSync(backups)
  .filter((name) => /^\d{8}T\d{9}Z$/.test(name))
  .sort()
  .at(-1);
if (!newest) throw new Error("There is no backup. Run `ops backup` first");
const saved = JSON.parse(readFileSync(join(backups, newest, "contents.json"), "utf8")).tables;
const [report] = JSON.parse(await ask("/reports?limit=100")).items.slice(-1);
const file = report && (await ask(`/reports/${report.hash}/result`));
await untilIndexed();
const before = await contentsOf([...ONLY_HERE, ...ON_CHAIN]);
for (const table of ["reports", "locks"]) {
  const [then, now] = [saved[table].rows, before[table].rows];
  if (then === 0 || now <= then) {
    throw new Error(`${then} ${table} in the backup and ${now} now, so this proves nothing`);
  }
}

for (const name of ["api", "indexer", "reporter"]) await hand(`stop-${name}`);
say("the services have ended");
const name = new URL(DATABASE_URL).pathname.slice(1);
const other = new URL(DATABASE_URL);
other.pathname = "/template1";
await query(other.href, `drop database "${name}" with (force)`);
await query(other.href, `create database "${name}"`);
say("the database is lost, and there is an empty one");

const dump = join(backups, newest, "database.dump");
const options = ["--exit-on-error", "--no-owner", "--no-privileges", "--dbname", DATABASE_URL];
execFileSync("pg_restore", [...options, dump], { stdio: "inherit" });
say(`${newest} is restored`);
const restored = await contentsOf(ONLY_HERE);
for (const table of ONLY_HERE) {
  if (!same(restored[table], saved[table])) throw new Error(`${table} isn't what the backup had`);
}

// Railway does this before it starts a new API.
execFileSync(process.execPath, ["services/api/dist/migrate.js"], {
  env: { ...process.env, APP_ENV: "rehearsal", APP_COMMIT: "0".repeat(40) },
  stdio: "inherit",
});
for (const name of ["api", "indexer", "reporter"]) await hand(`start-${name}`);
say("the services are back");

// Nobody has sent a transaction in the meantime, so the chain still says the same.
await untilIndexed();
const now = await contentsOf(ON_CHAIN);
for (const table of ON_CHAIN) {
  if (!same(now[table], before[table])) {
    throw new Error(`${table} has ${JSON.stringify(now[table])}, and had ${JSON.stringify(before[table])}`);
  }
}
say(`the indexer has read again what the backup didn't know: ${before.locks.rows - saved.locks.rows} locks`);
if (!file.equals(await ask(`/reports/${report.hash}/result`))) throw new Error("A report has changed");
say(`${saved.reports.rows} reports are back. ${before.reports.rows - saved.reports.rows} were newer than the backup`);
