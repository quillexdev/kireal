// Checks Foundry's output for the three contracts: the ABI is the one in docs/17 section 4, every source is
// MIT-licensed, the compiler settings are the pinned ones and the size fits. Run it after `forge build`.
import { readFileSync } from "node:fs";
import { locksAbi, mathAbi, reportsAbi } from "../../packages/engine/src/abi.ts";

const compiler = "0.8.30+commit.73712a01";
/** Errors from OpenZeppelin that docs/17 section 4 names next to KirealLocks' own. */
const inherited = { KirealLocks: ["error ReentrancyGuardReentrantCall()", "error SafeERC20FailedOperation(address token)"] };
/** Errors from Uniswap's math libraries. Solidity lists only those that a contract declares, so this stays empty. */
const allowed = { KirealMath: [] };

const parameter = (p, indexed) => {
  const type = p.type.startsWith("tuple") ? `(${p.components.map((c) => parameter(c)).join(", ")})${p.type.slice(5)}` : p.type;
  return `${type}${indexed && p.indexed ? " indexed" : ""}${p.name ? ` ${p.name}` : ""}`;
};
const list = (items, indexed) => (items ?? []).map((p) => parameter(p, indexed)).join(", ");
/** One line for each ABI entry. The mutability `pure` counts as `view`, because that is what callers see. */
const describe = (abi) =>
  abi.map((entry) => {
    if (entry.type !== "function") return `${entry.type} ${entry.name ?? ""}(${list(entry.inputs, entry.type === "event")})`;
    const mutability = entry.stateMutability === "pure" ? "view" : entry.stateMutability;
    return `function ${entry.name}(${list(entry.inputs)}) ${mutability} returns (${list(entry.outputs)})`;
  });

let problems = 0;
const problem = (text) => {
  problems++;
  console.error(`PROBLEM ${text}`);
};

for (const [name, wanted] of Object.entries({ KirealMath: mathAbi, KirealLocks: locksAbi, KirealReports: reportsAbi })) {
  const artifact = JSON.parse(readFileSync(new URL(`../out/${name}.sol/${name}.json`, import.meta.url), "utf8"));
  const mine = new Set(describe(artifact.abi));
  const expected = new Set([...describe(wanted), ...(inherited[name] ?? []), ...(allowed[name] ?? [])]);
  // docs/17 names no return values for functions with a single unnamed one, and Solidity doesn't either.
  for (const line of expected) if (!mine.has(line)) problem(`${name} lacks: ${line}`);
  for (const line of mine) if (!expected.has(line)) problem(`${name} also has: ${line}`);

  const { metadata } = artifact;
  if (metadata.compiler.version !== compiler) problem(`${name} was built with ${metadata.compiler.version}`);
  const { optimizer, evmVersion, viaIR, metadata: extra } = metadata.settings;
  if (!optimizer.enabled || optimizer.runs !== 10000 || evmVersion !== "cancun" || viaIR || extra.bytecodeHash !== "none") {
    problem(`${name} was built with other settings: ${JSON.stringify(metadata.settings)}`);
  }
  for (const [file, source] of Object.entries(metadata.sources)) {
    if (source.license !== "MIT") problem(`${file} in ${name} has the license ${source.license}`);
  }
  const code = artifact.deployedBytecode.object;
  if (/__\$/.test(code) || Object.keys(artifact.deployedBytecode.linkReferences ?? {}).length > 0) problem(`${name} isn't linked`);
  // DELEGATECALL, CALLCODE and SELFDESTRUCT must not exist. Walk over the code, because PUSH data can contain those bytes.
  const bytes = Buffer.from(code.slice(2), "hex");
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0xfe && i > bytes.length - 80) break; // the metadata at the end isn't code
    if (bytes[i] >= 0x60 && bytes[i] <= 0x7f) i += bytes[i] - 0x5f;
    else if ([0xf2, 0xf4, 0xff].includes(bytes[i])) problem(`${name} has the opcode 0x${bytes[i].toString(16)} at ${i}`);
  }
  if (bytes.length > 24576) problem(`${name} is too large: ${bytes.length} bytes`);
  const sources = Object.keys(metadata.sources).length;
  console.log(`${name}: ${mine.size} ABI entries, ${sources} sources, all MIT, ${bytes.length} bytes of code`);
}
if (problems > 0) process.exit(1);
console.log("The ABI, licenses and compiler settings are right");
