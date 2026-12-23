// Two checks that only help before the contracts are deployed, because nothing can be repaired afterwards. Run it after
// `forge build`:
//   node contracts/script/check-compiler.mjs
// 1. The source that `ops contracts-verify` publishes gives exactly the code that gets deployed, down to the hash of the
//    source at its end. Only then can the explorers call it an exact match.
// 2. Bugs that are known in this compiler's optimizer don't touch the code: without the steps that have them, it comes
//    out the same. The list is https://docs.soliditylang.org/en/latest/bugs.html, read on 23 December 2026.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const VERSION = "0.8.30";
const root = fileURLToPath(new URL("..", import.meta.url));
const solc = join(homedir(), `.svm/${VERSION}/solc-${VERSION}`);
/** What solc does if nobody tells it otherwise. The letters are the steps of its Yul optimizer. */
const STEPS =
  "dhfoDgvulfnTUtnIfxa[r]EscLMVcul [j]Trpeulxa[r]cLgvifMCTUca[r]LSsTFOtfDnca[r]IulcscCTUtgvifMx[scCTUt] TOntnfDIulgvifMjmul[jul] VcTOcul jmul:fDnTOcmuO";
const VARIANTS = [
  ["with the usual steps written out", ""],
  ["without LoadResolver and EqualStoreEliminator, which have SOL-2026-7", "LE"],
  ["without UnusedStoreEliminator, which has SOL-2026-10", "S"],
  ["without all three", "LES"],
];
const DETAILS = {
  peephole: true,
  inliner: true,
  jumpdestRemover: true,
  orderLiterals: true,
  deduplicate: true,
  cse: true,
  constantOptimizer: true,
  simpleCounterForLoopUncheckedIncrement: true,
  yul: true,
};

let problems = 0;
const problem = (text) => {
  problems++;
  console.error(`PROBLEM ${text}`);
};
const run = (program, args, input) =>
  execFileSync(program, args, {
    cwd: root,
    input,
    encoding: "utf8",
    maxBuffer: 2 ** 28,
    stdio: ["pipe", "pipe", "ignore"],
  });

/** The code of one contract, from the input that solc gets. */
function compile(name, input) {
  const wanted = ["evm.bytecode.object", "evm.deployedBytecode.object"];
  const outputSelection = { [`src/${name}.sol`]: { [name]: wanted } };
  const text = JSON.stringify({ ...input, settings: { ...input.settings, outputSelection } });
  const { contracts, errors = [] } = JSON.parse(run(solc, ["--standard-json"], text));
  const failed = errors.find(({ severity }) => severity === "error");
  if (failed) throw new Error(failed.formattedMessage);
  const { bytecode, deployedBytecode } = contracts[`src/${name}.sol`][name].evm;
  return { creation: `0x${bytecode.object}`, runtime: `0x${deployedBytecode.object}` };
}
/** The code without the metadata at its end, whose length is in the last two bytes. */
const cut = (code) => code.slice(0, -2 * (Number.parseInt(code.slice(-4), 16) + 2));

for (const name of ["KirealMath", "KirealLocks", "KirealReports"]) {
  const built = JSON.parse(readFileSync(join(root, `out/${name}.sol/${name}.json`), "utf8"));
  const nowhere = `0x${"0".repeat(39)}1`;
  const shown = run("forge", ["verify-contract", nowhere, `src/${name}.sol:${name}`, "--show-standard-json-input"]);
  const line = shown.split("\n").find((line) => line.startsWith("{") && line.includes('"language":"Solidity"'));
  if (!line) throw new Error(`Foundry doesn't show the input of ${name}: ${shown.slice(0, 300)}`);
  const input = JSON.parse(line);
  const { creation, runtime } = compile(name, input);
  const isSame = creation === built.bytecode.object && runtime === built.deployedBytecode.object;
  if (!isSame) problem(`The published source of ${name} gives other code than the one that gets deployed`);

  for (const [how, left] of VARIANTS) {
    const optimizerSteps = [...STEPS].filter((step) => !left.includes(step)).join("");
    const details = { ...DETAILS, yulDetails: { stackAllocation: true, optimizerSteps } };
    const settings = { ...input.settings, optimizer: { ...input.settings.optimizer, details } };
    if (cut(compile(name, { ...input, settings }).runtime) !== cut(runtime)) problem(`${name} differs ${how}`);
  }
  console.log(`${name}: the published source gives the deployed code, and ${VARIANTS.length} ways to compile it agree`);
}
if (problems > 0) process.exit(1);
