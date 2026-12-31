// The workbench: checks out a commit and runs commands against it. See docs/11 section 3.
//
//   node /opt/run.mjs <commit> "<command>" ["<command>" ...]   several commands run at the same time
//   node /opt/run.mjs --detach [--timeout <seconds>] <commit> "<command>" ...
//   node /opt/run.mjs --b64 <base64url JSON array of the arguments above>
//   node /opt/run.mjs status <job> | log <job> [lines] [command number] | list | stop <job>
//   node /opt/run.mjs serve                                    the service's own process
//
// The last line is always EXIT:<code>. Callers read that line, because railway ssh doesn't document its own code.
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const REPO = process.env.REPO_URL || "https://github.com/quillexdev/kireal.git";
const WORK = "/work";
const GIT = join(WORK, "repo.git");
const TREES = join(WORK, "trees");
const JOBS = join(existsSync("/data") ? "/data" : WORK, "jobs");
const KEEP_TREES = 5;
const KEEP_JOBS = 300;
const DEFAULT_TIMEOUT = 600;
const CORES = process.env.WORKBENCH_CORES || "8";
const PATH = [
  "/opt/cargo/bin",
  "/opt/foundry/bin",
  "/opt/slither/bin",
  "/usr/lib/postgresql/18/bin",
  "/usr/local/sbin",
  "/usr/local/bin",
  "/usr/sbin",
  "/usr/bin",
  "/sbin",
  "/bin",
].join(":");
const ENV = {
  ...process.env,
  PATH,
  HOME: "/root",
  CI: "true",
  FORCE_COLOR: "0",
  NO_COLOR: "1",
  RUSTUP_HOME: "/opt/rustup",
  CARGO_HOME: "/opt/cargo",
  CARGO_TARGET_DIR: join(WORK, "cargo"),
  // The host reports all of its cores, but this container may use eight.
  PARALLEL_LIMIT: CORES,
  RAYON_NUM_THREADS: CORES,
  CARGO_BUILD_JOBS: CORES,
  FOUNDRY_THREADS: CORES,
  UV_THREADPOOL_SIZE: CORES,
  npm_config_store_dir: join(WORK, "pnpm-store"),
  PNPM_CONFIG_STORE_DIR: join(WORK, "pnpm-store"),
};

const git = (...args) =>
  execFileSync("git", args, { env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** One process at a time per name. A lock whose owner is gone is taken over. */
async function withLock(name, work) {
  mkdirSync(WORK, { recursive: true });
  const file = join(WORK, `${name}.lock`);
  for (;;) {
    try {
      const fd = openSync(file, "wx");
      writeFileSync(fd, String(process.pid));
      closeSync(fd);
      break;
    } catch {
      let owner = 0;
      try {
        owner = Number(readFileSync(file, "utf8"));
      } catch {}
      let age = 0;
      try {
        age = Date.now() - statSync(file).mtimeMs;
      } catch {
        continue;
      }
      if ((owner > 0 && !alive(owner)) || (owner === 0 && age > 5000)) rmSync(file, { force: true });
      else await sleep(200);
    }
  }
  try {
    return await work();
  } finally {
    rmSync(file, { force: true });
  }
}

/** A clean checkout of the commit with its dependencies installed. Later calls reuse it. */
async function prepare(ref, say, jobId) {
  const commit = await withLock("git", () => {
    if (!existsSync(GIT)) git("clone", "--quiet", "--bare", REPO, GIT);
    const known = () => {
      try {
        return git("-C", GIT, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
      } catch {
        return "";
      }
    };
    let id = /^[0-9a-f]{40}$/.test(ref) ? known() : "";
    if (!id) {
      git("-C", GIT, "fetch", "--quiet", "--prune", "--tags", "--force", "origin", "+refs/heads/*:refs/heads/*");
      id = known();
    }
    if (!id) throw new Error(`Commit ${ref} isn't in the repository. Push it first.`);
    return id;
  });
  const tree = join(TREES, commit);
  await withLock(`tree-${commit}`, async () => {
    const mark = join(TREES, `${commit}.ready`);
    if (existsSync(mark) && existsSync(tree)) return;
    rmSync(tree, { recursive: true, force: true });
    await withLock("git", () => {
      git("-C", GIT, "worktree", "prune");
      git("-C", GIT, "worktree", "add", "--quiet", "--force", "--detach", tree, commit);
    });
    if (existsSync(join(tree, "pnpm-lock.yaml"))) {
      const started = Date.now();
      const code = await stream(
        "pnpm install --frozen-lockfile --prefer-offline --reporter=append-only",
        tree,
        300,
        (text) => say(text, true),
      );
      if (code !== 0) {
        print(tail(join(JOBS, jobId, "0.log"), 40));
        throw new Error("pnpm install failed");
      }
      say(`Dependencies installed in ${((Date.now() - started) / 1000).toFixed(0)}s\n`);
    }
    writeFileSync(mark, new Date().toISOString());
  });
  await withLock("prune", () => pruneTrees(commit));
  return { commit, tree };
}

function pruneTrees(current) {
  const busy = new Set(
    jobs()
      .filter((j) => j.state === "running")
      .map((j) => j.commit),
  );
  const ready = readdirSync(TREES)
    .filter((f) => f.endsWith(".ready"))
    .map((f) => ({ id: f.slice(0, 40), at: statSync(join(TREES, f)).mtimeMs }));
  ready.sort((a, b) => b.at - a.at);
  for (const { id } of ready.slice(KEEP_TREES)) {
    if (id === current || busy.has(id)) continue;
    rmSync(join(TREES, `${id}.ready`), { force: true });
    rmSync(join(TREES, id), { recursive: true, force: true });
  }
}

const groups = new Set();
function stopGroups() {
  for (const pid of groups) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {}
  }
}

/** Runs a command in its own process group, so that a timeout stops everything it started. */
function stream(command, cwd, seconds, onText) {
  return new Promise((resolve) => {
    const child = spawn("bash", ["-o", "pipefail", "-c", command], {
      cwd,
      env: ENV,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (child.pid) groups.add(child.pid);
    let timedOut = false;
    const kill = (signal) => {
      try {
        process.kill(-child.pid, signal);
      } catch {}
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill("SIGTERM");
      setTimeout(() => kill("SIGKILL"), 5000).unref();
    }, seconds * 1000);
    child.stdout.on("data", (d) => onText(d.toString()));
    child.stderr.on("data", (d) => onText(d.toString()));
    child.on("error", (e) => {
      clearTimeout(timer);
      onText(`${e.message}\n`);
      resolve(127);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      groups.delete(child.pid);
      if (timedOut) onText(`\nStopped after ${seconds}s.\n`);
      resolve(timedOut ? 124 : (code ?? (signal ? 137 : 1)));
    });
  });
}

const jobFile = (id) => join(JOBS, id, "job.json");
const saveJob = (job) => writeFileSync(jobFile(job.id), JSON.stringify(job, null, 1));
function jobs() {
  if (!existsSync(JOBS)) return [];
  return readdirSync(JOBS)
    .map((id) => readJson(jobFile(id)))
    .filter(Boolean)
    .map((j) => {
      if (j.state === "running" && j.pid && (j.boot !== bootId() || !alive(j.pid)))
        return { ...j, state: "lost", code: 137 };
      return j;
    });
}
function bootId() {
  // A redeploy starts a new container, and process IDs from the old one mean nothing there. The moment at which its first
  // process started never changes. The dates of /proc/1 do, whenever the kernel has dropped them from its memory.
  try {
    // The name of the process, in brackets, can have spaces. The start is field 22, and field 3 follows the name.
    const stat = readFileSync("/proc/1/stat", "utf8");
    const started = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
    return createHash("sha256")
      .update(readFileSync("/etc/hostname", "utf8") + readFileSync("/proc/sys/kernel/random/boot_id", "utf8") + started)
      .digest("hex")
      .slice(0, 12);
  } catch {
    return "";
  }
}
function newJob(ref, commands, timeout) {
  mkdirSync(JOBS, { recursive: true });
  const old = jobs()
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .slice(KEEP_JOBS);
  for (const j of old) if (j.state !== "running") rmSync(join(JOBS, j.id), { recursive: true, force: true });
  const id = `${new Date().toISOString().replace(/\D/g, "").slice(4, 14)}-${randomBytes(2).toString("hex")}`;
  mkdirSync(join(JOBS, id));
  const job = {
    id,
    ref,
    commit: null,
    commands,
    timeout,
    state: "running",
    code: null,
    pid: process.pid,
    boot: bootId(),
    startedAt: new Date().toISOString(),
    results: [],
  };
  saveJob(job);
  return job;
}

async function execute(job, print) {
  const setup = join(JOBS, job.id, "0.log");
  const say = (text, quiet) => {
    appendFileSync(setup, text);
    if (!quiet) print(text);
  };
  try {
    const { commit, tree } = await prepare(job.ref, say, job.id);
    job.commit = commit;
    saveJob(job);
    const single = job.commands.length === 1;
    await Promise.all(
      job.commands.map(async (command, i) => {
        const log = join(JOBS, job.id, `${i + 1}.log`);
        const started = Date.now();
        let held = "";
        writeFileSync(log, `$ ${command}\n`);
        const code = await stream(command, tree, job.timeout, (text) => {
          appendFileSync(log, text);
          if (single) print(text);
          else held += text;
        });
        const seconds = Number(((Date.now() - started) / 1000).toFixed(1));
        job.results[i] = { command, code, seconds };
        saveJob(job);
        if (!single)
          print(`\n===== ${code === 0 ? "PASS" : `FAIL (${code})`} [${i + 1}] ${command} (${seconds}s)\n${held}`);
      }),
    );
    job.code = job.results.every((r) => r.code === 0) ? 0 : (job.results.find((r) => r.code !== 0)?.code ?? 1);
  } catch (error) {
    const detail = error.stderr ? `${error.message}\n${error.stderr}` : error.message;
    say(`${detail}\n`);
    job.code = 1;
    job.error = error.message;
  }
  job.state = "done";
  job.finishedAt = new Date().toISOString();
  saveJob(job);
  return job.code;
}

function outcome(result, job) {
  if (!result) return job.state === "running" ? "running" : "no result";
  return `${result.code === 0 ? "pass" : `fail ${result.code}`} ${result.seconds}s`;
}
function summary(job) {
  const lines = [
    `job ${job.id}  ${job.state}  commit ${(job.commit ?? job.ref).slice(0, 12)}  started ${job.startedAt}`,
  ];
  job.commands.forEach((command, i) => {
    const r = job.results[i];
    lines.push(`  [${i + 1}] ${outcome(r, job)}  ${command}`);
  });
  if (job.error) lines.push(`  ${job.error}`);
  return lines.join("\n");
}
const tail = (file, n) => {
  try {
    return readFileSync(file, "utf8").split("\n").slice(-n).join("\n");
  } catch {
    return "";
  }
};
const print = (text) => process.stdout.write(text);
const exit = (code) => {
  process.stdout.write(`\nEXIT:${code}\n`, () => process.exit(code));
};

async function main(argv) {
  if (argv[0] === "--b64") return main(JSON.parse(Buffer.from(argv[1], "base64url").toString("utf8")));
  if (argv[0] === "serve") return serve();
  if (argv[0] === "run-job") {
    const job = readJson(jobFile(argv[1]));
    job.pid = process.pid;
    saveJob(job);
    onStop(job);
    await execute(job, () => {});
    return;
  }
  if (["status", "log", "stop"].includes(argv[0])) {
    const job = jobs().find((j) => j.id === argv[1]);
    if (!job) {
      print(`There is no job ${argv[1]}\n`);
      return exit(2);
    }
    if (argv[0] === "stop") {
      if (job.state === "running") {
        try {
          process.kill(job.pid, "SIGTERM");
        } catch {}
      }
      print(`Stopped ${job.id}\n`);
      return exit(0);
    }
    if (argv[0] === "log") {
      const which = argv[3] ? [Number(argv[3])] : [0, ...job.commands.keys().map((i) => i + 1)];
      for (const i of which)
        print(
          `--- ${i === 0 ? "setup" : job.commands[i - 1]}\n${tail(join(JOBS, job.id, `${i}.log`), Number(argv[2]) || 40)}\n`,
        );
      return exit(0);
    }
    print(`${summary(job)}\n`);
    if (job.state === "running") {
      print("RUNNING\n");
      return exit(0);
    }
    return exit(job.code ?? 1);
  }
  if (argv[0] === "list") {
    for (const j of jobs().slice(-15)) print(`${summary(j)}\n`);
    return exit(0);
  }

  let detach = false,
    timeout = DEFAULT_TIMEOUT;
  const rest = [...argv];
  while (rest[0]?.startsWith("--")) {
    const flag = rest.shift();
    if (flag === "--detach") {
      detach = true;
      if (timeout === DEFAULT_TIMEOUT) timeout = 6 * 3600;
    } else if (flag === "--timeout") timeout = Number(rest.shift());
    else {
      print(`Unknown option ${flag}\n`);
      return exit(2);
    }
  }
  const [ref, ...commands] = rest;
  if (!ref || commands.length === 0 || !/^[\w./-]+$/.test(ref) || !(timeout > 0)) {
    print('Usage: run.mjs [--detach] [--timeout s] <commit> "<command>" ...\n');
    return exit(2);
  }
  const job = newJob(ref, commands, timeout);
  if (detach) {
    // The job belongs to its own session, so a dropped SSH connection doesn't end it.
    const child = spawn(process.execPath, ["/opt/run.mjs", "run-job", job.id], {
      detached: true,
      stdio: "ignore",
      env: ENV,
    });
    child.unref();
    job.pid = child.pid;
    saveJob(job);
    print(`JOB:${job.id}\n`);
    return exit(0);
  }
  onStop(job);
  const code = await execute(job, print);
  print(`\n${summary(job)}\n`);
  return exit(code);
}

/** A stopped job takes everything it started with it. */
function onStop(job) {
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    process.on(signal, () => {
      stopGroups();
      saveJob({ ...job, state: "stopped", code: 143 });
      process.exit(143);
    });
  }
}

function serve() {
  mkdirSync(TREES, { recursive: true });
  mkdirSync(JOBS, { recursive: true });
  const port = Number(process.env.PORT) || 8080;
  createServer((request, response) => {
    const ok = request.url === "/healthz";
    response.writeHead(ok ? 200 : 404, { "content-type": "application/json" });
    response.end(
      JSON.stringify(
        ok ? { ok: true, running: jobs().filter((j) => j.state === "running").length } : { error: "not found" },
      ),
    );
  }).listen(port, "::", () => console.log(`workbench listening on ${port}`));
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => process.exit(0));
}

await main(process.argv.slice(2));
