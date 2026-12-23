import { type ChildProcess, spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";

/** The usual port belongs to the process that this container runs all the time. */
const PORT = 8_099;

/** The autopilot in a process of its own, started with the same command as in its container. */
export class Pilot {
  private child: ChildProcess | null = null;
  private exited: Promise<string> = Promise.resolve("nothing");

  get isRunning(): boolean {
    return this.child !== null && this.child.exitCode === null && this.child.signalCode === null;
  }

  start(): void {
    const [, main] = process.argv;
    if (!main) throw new Error("This process doesn't know its own file");
    const child = spawn(process.execPath, [...process.execArgv, main, "autopilot"], {
      env: { ...process.env, PORT: String(PORT) },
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
    if (signal === "SIGKILL") killBrowsers();
    return ending;
  }

  /** How it ended, if it did so by itself. */
  ending(): Promise<string> {
    return this.exited;
  }
}

/** Playwright gives every browser a group of its own, which would go on without the process that has started it. */
function killBrowsers(): void {
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      if (readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("chrome-headless-shell")) {
        process.kill(Number(pid), "SIGKILL");
      }
    } catch {
      // It has ended in the meantime.
    }
  }
}
