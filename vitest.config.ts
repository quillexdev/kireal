import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    {
      // Services import their migrations as text. esbuild does the same when it bundles them.
      name: "sql-as-text",
      enforce: "pre",
      load(id) {
        return id.endsWith(".sql") ? `export default ${JSON.stringify(readFileSync(id, "utf8"))};` : null;
      },
    },
  ],
  test: {
    include: ["packages/**/*.test.ts", "services/**/*.test.ts", "apps/web/**/*.test.ts"],
    testTimeout: 120_000,
    hookTimeout: 60_000,
    // Containers report the host's cores, so the workbench passes its own limit.
    maxWorkers: Number(process.env.PARALLEL_LIMIT) || undefined,
  },
});
