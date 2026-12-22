import { spawn } from "node:child_process";
import type { Log } from "@kireal/service-shared/log";

/**
 * Runs Foundry in the contracts' folder. Keys and URLs only travel through the environment of the child process, never
 * through its arguments, where other processes could read them.
 */
export function forge(
  args: readonly string[],
  { cwd, env, log, timeoutMs = 300_000 }: { cwd: string; env: Record<string, string>; log: Log; timeoutMs?: number },
): Promise<string> {
  return new Promise((resolve, reject) => {
    const { PATH = "", HOME = "/tmp" } = process.env;
    const child = spawn("forge", args, { cwd, env: { PATH, HOME, NO_COLOR: "1", ...env }, timeout: timeoutMs });
    let output = "";
    const collect = (data: Buffer) => {
      output += data;
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.on("error", reject);
    child.on("close", (code) => {
      for (const line of output.split("\n").filter(Boolean)) log.debug({ forge: args[0] }, line);
      if (code === 0) resolve(output);
      else reject(new Error(`forge ${args[0]} ended with ${code}: ${output.trim().split("\n").slice(-6).join(" | ")}`));
    });
  });
}
