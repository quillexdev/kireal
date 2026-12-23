import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";

/** The usual port belongs to the process that this container runs all the time. */
const PORT = Number(process.env.PORT ?? 8_080) + 19;
/** Everything that a pilot starts inherits this variable, also a browser with a group of its own. */
const MARK = "KIREAL_PILOT";

/** The autopilot in a process of its own, started with the same command as in its container. */
export class Pilot {
  private readonly mark = randomUUID();
  private child: ChildProcess | null = null;
  private exited: Promise<string> = Promise.resolve("nothing");

  get isRunning(): boolean {
    return this.child !== null && this.child.exitCode === null && this.child.signalCode === null;
  }

  start(): void {
    const [, main] = process.argv;
    if (!main) throw new Error("This process doesn't know its own file");
    const child = spawn(process.execPath, [...process.execArgv, main, "autopilot"], {
      env: { ...process.env, PORT: String(PORT), [MARK]: this.mark },
      stdio: ["ignore", "inherit", "inherit"],
      // It leads a group with everything that it starts, so that all of it can end at once, as in a container.
      detached: true,
    });
    this.child = child;
    this.exited = new Promise((done) => {
      child.once("error", (error) => done(error.message));
      child.once("exit", (code, signal) => done(signal ?? `code ${code}`));
    });
  }

  /** Ends the process with everything that it has started, and says how it ended. */
  async end(signal: "SIGTERM" | "SIGKILL"): Promise<string> {
    const pid = this.child?.pid;
    if (pid === undefined || !this.isRunning) return this.exited;
    // A deployment only asks the process itself, and gives it time to put everything away.
    if (signal === "SIGTERM") process.kill(pid, signal);
    else process.kill(-pid, signal);
    const ending = await this.exited;
    if (signal === "SIGKILL") killBrowsers(this.mark);
    return ending;
  }

  /** How it ended, if it did so by itself. */
  ending(): Promise<string> {
    return this.exited;
  }
}

/** Playwright gives every browser a group of its own, which would go on without the process that has started it. */
function killBrowsers(mark: string): void {
  const read = (pid: string, file: string) => readFileSync(`/proc/${pid}/${file}`, "utf8");
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      const isBrowser = read(pid, "cmdline").includes("chrome-headless-shell");
      if (isBrowser && read(pid, "environ").includes(`${MARK}=${mark}`)) process.kill(Number(pid), "SIGKILL");
    } catch {
      // It has ended in the meantime.
    }
  }
}
