// Checks Foundry's output for the three contracts: the ABI is the one in docs/17 section 4, every source is
// MIT-licensed, the compiler settings are the pinned ones and the size fits. Their code has to be the one whose hash is
// in contracts/code.json, and the code that packages/chain sends along with its calls has to be the one that was built,
// too. Run it after `forge build`, which needs the tests as well.
//   node contracts/script/check-build.mjs [--write]      --write puts the new hashes and the new code there
import { readFileSync, writeFileSync } from "node:fs";
import { keccak256 } from "viem";
import { locksAbi, mathAbi, reportsAbi } from "../../packages/engine/src/abi.ts";

const compiler = "0.8.30+commit.73712a01";
/** Errors from OpenZeppelin that docs/17 section 4 names next to KirealLocks' own. */
const inherited = {
  KirealLocks: ["error ReentrancyGuardReentrantCall()", "error SafeERC20FailedOperation(address token)"],
};

const parameter = (p, indexed) => {
  const type = p.type.startsWith("tuple")
    ? `(${p.components.map((c) => parameter(c)).join(", ")})${p.type.slice(5)}`
    : p.type;
  return `${type}${indexed && p.indexed ? " indexed" : ""}${p.name ? ` ${p.name}` : ""}`;
};
const list = (items, indexed) => (items ?? []).map((p) => parameter(p, indexed)).join(", ");
/** One line for each ABI entry. The mutability `pure` counts as `view`, because that is what callers see. */
const describe = (abi) =>
  abi.map((entry) => {
    if (entry.type !== "function")
      return `${entry.type} ${entry.name ?? ""}(${list(entry.inputs, entry.type === "event")})`;
    const mutability = entry.stateMutability === "pure" ? "view" : entry.stateMutability;
    return `function ${entry.name}(${list(entry.inputs)}) ${mutability} returns (${list(entry.outputs)})`;
  });

let problems = 0;
const problem = (text) => {
  problems++;
  console.error(`PROBLEM ${text}`);
};

const read = (name) => JSON.parse(readFileSync(new URL(`../out/${name}.sol/${name}.json`, import.meta.url), "utf8"));
/** The pinned compiler and its settings, and no source with another license. */
const checkSettings = (name, metadata) => {
  if (metadata.compiler.version !== compiler) problem(`${name} was built with ${metadata.compiler.version}`);
  const { optimizer, evmVersion, viaIR, metadata: extra } = metadata.settings;
  if (
    !optimizer.enabled ||
    optimizer.runs !== 10000 ||
    evmVersion !== "cancun" ||
    viaIR ||
    extra.bytecodeHash !== "ipfs"
  ) {
    problem(`${name} was built with other settings: ${JSON.stringify(metadata.settings)}`);
  }
  for (const [file, source] of Object.entries(metadata.sources)) {
    if (source.license !== "MIT") problem(`${file} in ${name} has the license ${source.license}`);
  }
};

const hashes = {};
for (const [name, wanted] of Object.entries({
  KirealMath: mathAbi,
  KirealLocks: locksAbi,
  KirealReports: reportsAbi,
})) {
  const artifact = read(name);
  const mine = new Set(describe(artifact.abi));
  const expected = new Set([...describe(wanted), ...(inherited[name] ?? [])]);
  for (const line of expected) if (!mine.has(line)) problem(`${name} lacks: ${line}`);
  for (const line of mine) if (!expected.has(line)) problem(`${name} also has: ${line}`);

  const { metadata } = artifact;
  checkSettings(name, metadata);
  const code = artifact.deployedBytecode.object;
  if (/__\$/.test(code) || Object.keys(artifact.deployedBytecode.linkReferences ?? {}).length > 0)
    problem(`${name} isn't linked`);
  // DELEGATECALL, CALLCODE and SELFDESTRUCT must not exist. Walk over the code, because PUSH data can contain those bytes.
  const bytes = Buffer.from(code.slice(2), "hex");
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0xfe && i > bytes.length - 80) break; // the metadata at the end isn't code
    if (bytes[i] >= 0x60 && bytes[i] <= 0x7f) i += bytes[i] - 0x5f;
    else if ([0xf2, 0xf4, 0xff].includes(bytes[i]))
      problem(`${name} has the opcode 0x${bytes[i].toString(16)} at ${i}`);
  }
  if (bytes.length > 24576) problem(`${name} is too large: ${bytes.length} bytes`);
  hashes[name] = keccak256(code);
  const sources = Object.keys(metadata.sources).length;
  console.log(`${name}: ${mine.size} ABI entries, ${sources} sources, all MIT, ${bytes.length} bytes of code`);
}

const isWriting = process.argv.includes("--write");
/** Puts a text into a file, or says that the file has another one. */
const keep = (file, text) => {
  const place = new URL(`../../${file}`, import.meta.url);
  if (isWriting) writeFileSync(place, text);
  if (readFileSync(place, "utf8") !== text) problem(`${file} isn't what was built`);
};
// The hash that the chain knows a contract by. The deployment compares it too, in case an image was built differently.
keep("contracts/code.json", `${JSON.stringify(hashes, null, 2)}\n`);

const trial = read("TrialSales");
checkSettings("TrialSales", trial.metadata);
keep(
  "packages/chain/src/trial-code.ts",
  `// Written by contracts/script/check-build.mjs from contracts/lens/TrialSales.sol.
export const TRIAL_SALES =
  "${trial.bytecode.object}";
`,
);
console.log(`TrialSales: ${(trial.bytecode.object.length - 2) / 2} bytes, never deployed`);

if (problems > 0) process.exit(1);
console.log("The ABI, licenses and compiler settings are right");
