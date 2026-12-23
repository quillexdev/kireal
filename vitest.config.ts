import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";

const sqlAsText = {
  // Services import their migrations as text. esbuild does the same when it bundles them.
  name: "sql-as-text",
  enforce: "pre" as const,
  load(id: string) {
    return id.endsWith(".sql") ? `export default ${JSON.stringify(readFileSync(id, "utf8"))};` : null;
  },
};
const limits = {
  testTimeout: 120_000,
  hookTimeout: 60_000,
  // Containers report the host's cores, so the workbench passes its own limit.
  maxWorkers: Number(process.env.PARALLEL_LIMIT) || undefined,
};
const folders = ["packages", "services", "apps/web", "scripts", "contracts/script", "engine/rust"];
const where = (ending: string) => folders.map((folder) => `${folder}/**/*${ending}`);

export default defineConfig({
  test: {
    ...limits,
    projects: [
      {
        plugins: [sqlAsText],
        test: {
          ...limits,
          name: "unit",
          include: where(".test.ts"),
          exclude: ["**/node_modules/**", ...where(".db.test.ts")],
        },
      },
      {
        plugins: [sqlAsText],
        test: { ...limits, name: "database", include: where(".db.test.ts"), globalSetup: "scripts/test-postgres.mjs" },
      },
    ],
  },
});
