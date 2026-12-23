// Times both engines on the heaviest snapshot inside the reporter's container, where docs/05 section 8 sets a limit:
//   node scripts/heaviest.mjs <rehearsal|staging> [<engine-a.worker.js to try instead of the container's own>]
// It takes both of the container's cores for about 15 seconds.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const [environment, worker] = process.argv.slice(2);
if (!["rehearsal", "staging"].includes(environment)) {
  console.error("Usage: node scripts/heaviest.mjs <rehearsal|staging> [<engine-a.worker.js>]");
  process.exit(64);
}
const folder = "/tmp/heaviest";
const send = (path, name) => `base64 -d > ${folder}/${name} <<END\n${readFileSync(path).toString("base64")}\nEND`;
const parity = (name) => new URL(`../engine/parity/${name}`, import.meta.url);
const script = [
  `mkdir -p ${folder}`,
  ...["at-once.mjs", "heaviest-snapshot.mjs"].map((name) => send(parity(name), name)),
  ...(worker ? [send(worker, "engine-a.worker.js")] : []),
  `node ${folder}/at-once.mjs ${worker ? folder : "/app/dist"}/engine-a.worker.js /app/engine/kireal_engine 2>&1`,
  `CODE=$?; rm -rf ${folder}; exit $CODE`,
];
const { status } = spawnSync(
  "railway",
  ["ssh", "--service", "reporter", "--environment", environment, "--", "sh", "-s"],
  { input: `${script.join("\n")}\n`, stdio: ["pipe", "inherit", "inherit"], shell: process.platform === "win32" },
);
process.exit(status ?? 1);
