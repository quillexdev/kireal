// Copies what Foundry needs from the npm packages, after checking their versions:
//   node contracts/script/collect-artifacts.mjs [folder]     into this package, or into another folder
//   deps/             the MIT-licensed Solidity that Kireal's contracts import
//   test/artifacts/   Uniswap's own compiled contracts, for tests and test networks only
// Uniswap's PoolManager and v3 are never compiled here, because their compiler versions are fixed.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const place = resolve(process.argv[2] ?? root);
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const versions = { ...manifest.dependencies, ...manifest.devDependencies };
const require = createRequire(join(root, "package.json"));

/** The folder of an installed package. The version has to be the one in this package's manifest. */
function find(name) {
  for (const base of require.resolve.paths(name)) {
    const folder = join(base, name);
    if (!existsSync(join(folder, "package.json"))) continue;
    const { version } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
    if (version !== versions[name]) throw new Error(`${name} is ${version}, but this package pins ${versions[name]}`);
    return folder;
  }
  throw new Error(`${name} isn't installed`);
}

const deps = join(place, "deps");
rmSync(deps, { recursive: true, force: true });
cpSync(find("@openzeppelin/contracts"), join(deps, "@openzeppelin/contracts"), {
  recursive: true,
  filter: (source) => !source.endsWith("build") && !source.endsWith(".json"),
});
const libraries = join(find("@uniswap/v4-core"), "src/libraries");
const wanted = [
  "BitMath",
  "CustomRevert",
  "FixedPoint96",
  "FullMath",
  "SafeCast",
  "SqrtPriceMath",
  "SwapMath",
  "TickMath",
  "UnsafeMath",
];
mkdirSync(join(deps, "@uniswap/v4-core/src/libraries"), { recursive: true });
for (const name of wanted) {
  const source = readFileSync(join(libraries, `${name}.sol`), "utf8");
  if (!source.startsWith("// SPDX-License-Identifier: MIT")) throw new Error(`${name}.sol isn't MIT-licensed`);
  writeFileSync(join(deps, `@uniswap/v4-core/src/libraries/${name}.sol`), source);
}

const artifacts = [
  ["@uniswap/v3-core", "artifacts/contracts/UniswapV3Factory.sol/UniswapV3Factory.json"],
  ["@uniswap/v3-core", "artifacts/contracts/UniswapV3Pool.sol/UniswapV3Pool.json"],
  ["@uniswap/v3-periphery", "artifacts/contracts/lens/QuoterV2.sol/QuoterV2.json"],
  ["@uniswap/v3-periphery", "artifacts/contracts/lens/UniswapInterfaceMulticall.sol/UniswapInterfaceMulticall.json"],
  ["@uniswap/v4-core", "out/PoolManager.sol/PoolManager.json"],
  ["@uniswap/v4-core", "out/PoolModifyLiquidityTest.sol/PoolModifyLiquidityTest.json"],
  ["@uniswap/v4-core", "out/PoolSwapTest.sol/PoolSwapTest.json"],
  ["@uniswap/v4-periphery", "foundry-out/StateView.sol/StateView.json"],
  ["@uniswap/v4-periphery", "foundry-out/V4Quoter.sol/V4Quoter.json"],
];
const target = join(place, "test/artifacts");
rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
for (const [name, file] of artifacts) {
  const { abi, bytecode } = JSON.parse(readFileSync(join(find(name), file), "utf8"));
  const code = typeof bytecode === "string" ? bytecode : bytecode.object;
  if (!/^0x[0-9a-f]+$/i.test(code)) throw new Error(`${file} has no complete bytecode`);
  writeFileSync(join(target, file.split("/").at(-1)), JSON.stringify({ abi, bytecode: code }));
}
console.log(`Copied ${wanted.length} libraries, OpenZeppelin and ${readdirSync(target).length} artifacts`);
