import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { serveHealth } from "@kireal/service-shared/health";
import { toJson } from "@kireal/service-shared/json";
import { scrub } from "@kireal/service-shared/log";
import { start } from "@kireal/service-shared/start";
import { z } from "zod";
import { opsVars } from "./context.ts";

const onceVars = {
  DATA_DIR: opsVars.DATA_DIR,
  /** Every deployment has its own, and keeps it when its container starts again. */
  RAILWAY_DEPLOYMENT_ID: z
    .string()
    .regex(/^[\w-]+$/)
    .optional(),
};

/** What the volume remembers about the command of one deployment. */
const turnSchema = z.object({
  command: z.string(),
  startedAt: z.string(),
  /** Null until the command has ended. If its container stopped before that, it stays like this. */
  ending: z.string().nullable(),
});
type Turn = z.infer<typeof turnSchema>;

/**
 * Runs the command that OPS_COMMAND names, for when nobody can get into the container (docs/15 section 6). Railway
 * starts a container again whenever its process ends, and a command that sends transactions must not run twice. So the
 * command gets a process of its own, and this one stays, however that ends. Should the container itself start again,
 * the volume knows that this deployment has already had its turn.
 */
export function runOnce(args: readonly string[]): Promise<void> {
  return start("ops", onceVars, async ({ env, log, life }) => {
    const command = scrub(args.join(" "));
    const usual = env.APP_ENV === "rehearsal" ? "idle" : "autopilot";
    const next = `Deploy ops again to run it once more, or set OPS_COMMAND back to ${usual}`;
    // It keeps this process alive, and answers from now on, so that the deployment succeeds and stays.
    const health = await serveHealth(env.PORT, {});
    life.onExit("health", () => health.close());

    const file = join(env.DATA_DIR, "once", `${env.RAILWAY_DEPLOYMENT_ID ?? hostname()}.json`);
    const turn: Turn = { command, startedAt: new Date().toISOString(), ending: null };
    try {
      const earlier = takeTurn(file, turn);
      if (earlier) {
        const { startedAt, ending } = earlier;
        const how = ending ?? "was interrupted";
        log.warn({ command, startedAt, next }, `the command of this deployment ${how} before. It doesn't run again`);
        return;
      }
    } catch (err) {
      const why = "After a restart, nothing would say that it has already run";
      log.error({ err, command, why, next }, "the command didn't run, because the volume can't be written");
      return;
    }

    const [, main = ""] = process.argv;
    const child = spawn(process.execPath, [...process.execArgv, main, ...args], {
      stdio: ["ignore", "inherit", "inherit"],
    });
    const ended = new Promise<string>((done) => {
      child.once("error", (error) => done(`couldn't start: ${error.message}`));
      child.once("exit", (code, signal) => done(signal ? `was killed by ${signal}` : code === 0 ? "passed" : "failed"));
    });
    life.onExit("the command", () => {
      child.kill("SIGTERM");
      return ended;
    });
    const ending = await ended;
    // The container stops, and the command with it. The volume goes on saying that it was interrupted.
    if (life.signal.aborted) return;
    try {
      writeFileSync(file, toJson({ ...turn, ending }), { flush: true });
    } catch (err) {
      log.warn({ err }, "couldn't write down how the command ended");
    }
    log[ending === "passed" ? "info" : "error"](
      { command, next },
      `the command ${ending}. This container does nothing more`,
    );
  });
}

/** Writes down that the command of this deployment starts now. If one has started before, it returns that one instead. */
function takeTurn(file: string, turn: Turn): Turn | null {
  mkdirSync(dirname(file), { recursive: true });
  try {
    writeFileSync(file, toJson(turn), { flag: "wx", flush: true });
    return null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return readTurn(file) ?? turn;
  }
}
function readTurn(file: string): Turn | null {
  try {
    return turnSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    // The process was killed while it wrote this. That there is a file says enough.
    return null;
  }
}
