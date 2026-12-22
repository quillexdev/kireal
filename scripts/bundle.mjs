// Bundles one service into a single file: node scripts/bundle.mjs <entry> <outfile>
import { build } from "esbuild";

const [entry, outfile] = process.argv.slice(2);
if (!entry || !outfile) throw new Error("Usage: bundle.mjs <entry> <outfile>");

const result = await build({
  entryPoints: [entry],
  outfile,
  bundle: true,
  platform: "node",
  target: "node24",
  format: "esm",
  sourcemap: true,
  loader: { ".sql": "text" },
  // pg loads this only when it is installed. Browser tools stay outside: they're installed in the ops image.
  external: ["pg-native", "playwright", "playwright-core", "@playwright/test", "@axe-core/playwright", "lighthouse"],
  // Some CommonJS dependencies call require() for Node's own modules.
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
  },
  metafile: true,
  logLevel: "warning",
});
const size = Object.values(result.metafile.outputs).reduce((sum, o) => sum + o.bytes, 0);
console.log(`${outfile}: ${(size / 1024).toFixed(0)} KB including source map`);
