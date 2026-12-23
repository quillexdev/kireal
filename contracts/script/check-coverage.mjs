// Fails unless the tests of the contracts reach every line, statement, branch and function of contracts/src. It only runs
// the suites that are named after a contract. The random ones reach everything too, but they don't say what a line does.
// Run it after collect-artifacts.mjs.
//   node contracts/script/check-coverage.mjs [summary]      a saved output of `forge coverage --report summary`
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const project = fileURLToPath(new URL("..", import.meta.url));
const COLUMNS = ["lines", "statements", "branches", "functions"];

/** What the tests don't reach in these files, as one sentence for each number. A file that isn't listed counts, too. */
export function gaps(summary, files) {
  const rows = new Map();
  for (const line of summary.split("\n")) {
    const [, file, ...cells] = line.split("|").map((cell) => cell.trim());
    if (file) rows.set(file, cells);
  }
  return files.flatMap((file) => {
    const cells = rows.get(file);
    if (!cells) return [`${file} isn't in the summary`];
    return COLUMNS.flatMap((what, i) => {
      // The percentage is rounded, so only the two counts behind it can tell.
      const [, reached, all] = /\((\d+)\/(\d+)\)$/.exec(cells[i] ?? "") ?? [];
      if (all === undefined) return [`${file}: the summary doesn't say how many ${what} were reached`];
      return reached === all ? [] : [`${file}: ${reached} of ${all} ${what}`];
    });
  });
}

function measure() {
  const args = ["coverage", "--report", "summary", "--match-contract", "^Kireal"];
  const { status, stdout, stderr, error } = spawnSync("forge", args, { cwd: project, encoding: "utf8" });
  if (error) throw error;
  if (status !== 0) throw new Error(`forge coverage failed:\n${`${stdout}${stderr}`.slice(-3000)}`);
  return stdout;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const files = readdirSync(new URL("../src/", import.meta.url), { recursive: true })
    .filter((name) => name.endsWith(".sol"))
    .map((name) => `src/${name.replaceAll("\\", "/")}`);
  const missing = gaps(process.argv[2] ? readFileSync(process.argv[2], "utf8") : measure(), files);
  for (const line of missing) console.error(`PROBLEM ${line}`);
  if (missing.length > 0) process.exit(1);
  console.log(`The tests reach everything in ${files.join(", ")}`);
}
