import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";

it("bundles for a browser without Node.js modules, viem or the Uniswap SDK", async () => {
  const result = await build({
    entryPoints: [fileURLToPath(new URL("./index.ts", import.meta.url))],
    bundle: true,
    write: false,
    platform: "browser",
    format: "esm",
    minify: true,
    metafile: true,
    logLevel: "silent",
  });
  const inputs = Object.keys(result.metafile.inputs);
  expect(inputs.filter((f) => /viem|@uniswap|abitype|jsbi/.test(f))).toEqual([]);
  expect(
    Object.values(result.metafile.inputs)
      .flatMap((i) => i.imports)
      .filter((i) => i.external),
  ).toEqual([]);
  const code = result.outputFiles[0]?.text ?? "";
  expect(code).not.toMatch(/\b(process|Buffer|require|fetch|Date\.now|setTimeout)\b/);
  expect(code.length).toBeLessThan(60_000);
});
