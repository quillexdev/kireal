// Starts the same bundle that is in the image, the way Railway and `railway ssh` do.
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { json } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { launchSteps, opsRuns, settings } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import { asc, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const POSTGRES = process.env.PG_BIN ?? "/usr/lib/postgresql/18/bin";
/** Browser tools aren't part of the bundle, so it has to be where Node finds them. */
const BUNDLE = join(ROOT, `services/ops/dist/test-${process.pid}`);
const CHAIN_ID = 46630;
const PATIENCE = { timeout: 45_000, interval: 50 };

interface Container {
  /** Everything that it has written, line by line. */
  readonly lines: readonly string[];
  /** The exit code of its first process. Null if a signal has ended it. */
  readonly exit: Promise<number | null>;
  /** What /readyz answers. 0 if nobody listens. */
  readonly readyz: () => Promise<number>;
  readonly isReady: () => Promise<void>;
  readonly says: (text: string) => Promise<void>;
  /** A deployment or a restart asks its first process to end. */
  readonly terminate: () => void;
  /** The end of a container without a warning: all of its processes are gone at once. */
  readonly kill: () => Promise<void>;
}

let database: TestDatabase;
/** The volume, and the programs that stand in for others. */
let folder: string;
/** Nobody listens here until a test starts a node. */
let nodePort: number;
let servers: Server[];
let containers: Container[];
beforeAll(async () => {
  const args = ["scripts/bundle.mjs", "services/ops/src/main.ts", join(BUNDLE, "main.js")];
  await promisify(execFile)(process.execPath, args, { cwd: ROOT });
});
afterAll(() => rmSync(BUNDLE, { recursive: true, force: true }));
beforeEach(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
  folder = mkdtempSync(join(tmpdir(), "ops-main-"));
  mkdirSync(join(folder, "programs"));
  servers = [];
  containers = [];
  nodePort = await freePort();
});
afterEach(async () => {
  for (const container of containers) await container.kill();
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  rmSync(folder, { recursive: true, force: true });
  await database.close();
});

async function freePort(): Promise<number> {
  const server = createServer().listen(0);
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, "close");
  return port;
}
/** A node that knows which network it's on, and nothing else. For the peer's API, there is nothing here either. */
async function startNode(chainId: number): Promise<void> {
  const server = createServer(async (request, response) => {
    if (request.method !== "POST") return void response.writeHead(404).end("{}");
    const { id, method } = (await json(request)) as { readonly id: number; readonly method: string };
    const missing = { error: { code: -32_601, message: `${method} isn't here` } };
    const answer = method === "eth_chainId" ? { result: `0x${chainId.toString(16)}` } : missing;
    response
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id, ...answer }));
  });
  servers.push(server);
  server.listen(nodePort, "127.0.0.1");
  await once(server, "listening");
}
/** Puts a shell script in the place of a program. */
const standIn = (program: string, script: string) =>
  writeFileSync(join(folder, "programs", program), `#!/bin/sh\n${script}\n`, { mode: 0o755 });

/** Stops the backup in the middle until the test lets it go on. */
function slowDump() {
  const [begun, open] = [join(folder, "begun"), join(folder, "open")];
  standIn("pg_dump", `touch ${begun}\nwhile [ ! -e ${open} ]; do sleep 0.05; done\nexec ${POSTGRES}/pg_dump "$@"`);
  return {
    hasBegun: () => vi.waitFor(() => expect(existsSync(begun)).toBe(true), PATIENCE),
    goOn: () => writeFileSync(open, ""),
  };
}

const address = (n: number) => `0x${String(n).padStart(40, "0")}`;
/** Made up. The wallet of this key has never had anything. */
const DEPLOYER_PRIVATE_KEY = `0x${randomBytes(32).toString("hex")}`;
async function start(changes: Readonly<Record<string, string>>, args: readonly string[] = []): Promise<Container> {
  const port = Number(changes.PORT ?? (await freePort()));
  const env = {
    PATH: [join(folder, "programs"), POSTGRES, process.env.PATH].join(":"),
    ...{ APP_ENV: "staging", APP_COMMIT: "c".repeat(40), CHAIN_ID: String(CHAIN_ID), PORT: String(port) },
    ...{ DATABASE_URL: database.url, DATA_DIR: folder, BACKUP_DIR: join(folder, "backups") },
    ...{ RAILWAY_DEPLOYMENT_ID: "first", RPC_URLS_A: `http://127.0.0.1:${nodePort}` },
    ...{ UNISWAP_V3_FACTORY: address(1), UNISWAP_V3_QUOTER: address(2), UNISWAP_V4_POOL_MANAGER: address(3) },
    ...{ UNISWAP_V4_STATE_VIEW: address(4), UNISWAP_V4_QUOTER: address(5), UNISWAP_MULTICALL: address(6) },
    ...{ WETH_ADDRESS: address(7), MATH_ADDRESS: address(8), LOCKS_ADDRESS: address(9), REPORTS_ADDRESS: address(10) },
    ...{ PUBLIC_API_URL: `http://127.0.0.1:${nodePort}`, PEER_API_URL: `http://127.0.0.1:${nodePort}` },
    ...{ WEB_URL: "http://127.0.0.1", INTERNAL_HMAC_SECRET: randomBytes(32).toString("hex"), DEPLOYER_PRIVATE_KEY },
    ...changes,
  };
  const child = spawn(process.execPath, ["--enable-source-maps", join(BUNDLE, "main.js"), ...args], {
    env,
    // Its own group of processes, so that nothing of it stays behind.
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const lines: string[] = [];
  for (const input of [child.stdout, child.stderr]) createInterface({ input }).on("line", (line) => lines.push(line));
  const exit = once(child, "exit").then(([code]) => code as number | null);
  const readyz = () =>
    fetch(`http://127.0.0.1:${port}/readyz`)
      .then(({ status }) => status)
      .catch(() => 0);
  const container: Container = {
    ...{ lines, exit, readyz },
    isReady: () => vi.waitFor(async () => expect(await readyz(), lines.join("\n")).toBe(200), PATIENCE),
    says: (text) => vi.waitFor(() => expect(lines.join("\n")).toContain(text), PATIENCE),
    terminate: () => void child.kill("SIGTERM"),
    async kill() {
      try {
        process.kill(-(child.pid as number), "SIGKILL");
      } catch (error) {
        // Everything has ended already.
        expect(error).toMatchObject({ code: "ESRCH" });
      }
      await exit;
    },
  };
  containers.push(container);
  return container;
}

const runs = () => database.db.select().from(opsRuns).orderBy(asc(opsRuns.id));
const settingOf = async (key: string) =>
  (await database.db.select().from(settings).where(eq(settings.key, key)))[0]?.value ?? null;

describe("a command in OPS_COMMAND", () => {
  it("answers while it runs and after it has ended, so that its deployment succeeds and stays", async () => {
    const dump = slowDump();
    const container = await start({ OPS_COMMAND: "backup" });
    await dump.hasBegun();
    expect(await container.readyz()).toBe(200);
    expect(await runs()).toMatchObject([{ command: "backup", passed: null }]);
    dump.goOn();
    await container.says("the command passed. This container does nothing more");
    expect(await runs()).toMatchObject([{ command: "backup", passed: true }]);
    expect(await container.readyz()).toBe(200);
    container.terminate();
    expect(await container.exit).toBe(0);
  });

  it("runs once for each deployment, however often its container starts again", async () => {
    const variables = { OPS_COMMAND: "notice We repair something" };
    const first = await start(variables);
    await first.says("the command passed");
    expect(await settingOf("notice")).toBe("We repair something");
    expect(await (await start(variables, ["notice", "--clear"])).exit).toBe(0);
    await first.kill();

    const again = await start(variables);
    await again.says("the command of this deployment passed before. It doesn't run again");
    expect(await again.readyz()).toBe(200);
    expect(await settingOf("notice")).toBeNull();
    await again.kill();

    await (await start({ ...variables, RAILWAY_DEPLOYMENT_ID: "second" })).says("the command passed");
    expect(await settingOf("notice")).toBe("We repair something");
    expect(await runs()).toHaveLength(3);
  });

  it.each(["SIGTERM", "SIGKILL"])("doesn't run again after %s in the middle of it", async (signal) => {
    const dump = slowDump();
    const container = await start({ OPS_COMMAND: "backup" });
    await dump.hasBegun();
    if (signal === "SIGTERM") {
      container.terminate();
      expect(await container.exit).toBe(0);
      // The command has had the same time to end in order as the container itself.
      expect(container.lines.filter((line) => line.includes('"msg":"stopped"'))).toHaveLength(2);
    } else await container.kill();
    dump.goOn();

    const again = await start({ OPS_COMMAND: "backup" });
    await again.says("the command of this deployment was interrupted before. It doesn't run again");
    expect(await again.readyz()).toBe(200);
    expect(await runs()).toHaveLength(1);
  });

  it("leaves its container there when it fails, or when the kernel kills it", async () => {
    const failed = await start({ OPS_COMMAND: "launch-reset T9" });
    await failed.says("the command failed. This container does nothing more");
    expect(await failed.readyz()).toBe(200);
    // This is what happens to a process that needs too much memory.
    standIn("pg_dump", "kill -KILL $PPID");
    const killed = await start({ OPS_COMMAND: "backup", RAILWAY_DEPLOYMENT_ID: "second" });
    await killed.says("the command was killed by SIGKILL. This container does nothing more");
    expect(await killed.readyz()).toBe(200);
  });

  it("isn't started when nothing could remember that it has run", async () => {
    writeFileSync(join(folder, "file"), "");
    const container = await start({ OPS_COMMAND: "locks-pause", DATA_DIR: join(folder, "file/data") });
    await container.says("the command didn't run, because the volume can't be written");
    // This one starts later. When it's done, the other one would have left something behind too.
    expect(await (await start({}, ["status"])).exit).toBe(0);
    expect(await runs()).toMatchObject([{ command: "status" }]);
    expect(await container.readyz()).toBe(200);
  });

  it("makes the deployment fail when there is no such command", async () => {
    const container = await start({ OPS_COMMAND: "statsu" });
    expect(await container.exit).toBe(64);
    expect(container.lines.join("\n")).toMatch(/Unknown command "statsu". Commands: acceptance, .*status/);
  });
});

describe("a command with arguments", () => {
  /** The container's service has the port, and its variables are there too. */
  async function bySsh(...args: string[]) {
    const service = createServer().listen(0);
    servers.push(service);
    await once(service, "listening");
    const PORT = String((service.address() as AddressInfo).port);
    const container = await start({ PORT, OPS_COMMAND: "autopilot" }, args);
    return { code: await container.exit, said: () => container.lines.join("\n") };
  }

  it("does its work while every node is away, if it doesn't need one", async () => {
    for (const command of ["backup", "restore-test", "status"]) expect((await bySsh(command)).code, command).toBe(0);
    expect(await runs()).toMatchObject([
      { command: "backup", passed: true },
      { command: "restore-test", passed: true },
      { command: "status", passed: true },
    ]);
  });

  it("says that it needs a node, and hasn't done anything without one", async () => {
    const { code, said } = await bySsh("lock-audit");
    expect(code).toBe(1);
    await vi.waitFor(() => expect(said()).toContain("needs one, so it hasn't done anything"));
    const error = 'No node of RPC_URLS_A answers. "lock-audit" needs one, so it hasn\'t done anything';
    expect(await runs()).toMatchObject([{ command: "lock-audit", passed: false, summary: { error } }]);
  });

  it("doesn't go on with a node of another network", async () => {
    await startNode(1);
    expect((await bySsh("lock-audit")).code).toBe(1);
    const error = `RPC_URLS_A is on chain 1, not on ${CHAIN_ID}`;
    expect(await runs()).toMatchObject([{ command: "lock-audit", passed: false, summary: { error } }]);
  });

  it("ends with 1 if it has failed or was ended too early, and with 64 if it doesn't exist", async () => {
    expect((await bySsh("launch-reset", "T9")).code).toBe(1);
    const dump = slowDump();
    const backup = await start({}, ["backup"]);
    await dump.hasBegun();
    backup.terminate();
    expect(await backup.exit).toBe(1);
    const { code, said } = await bySsh("statsu");
    expect(code).toBe(64);
    await vi.waitFor(() => expect(said()).toContain('Unknown command "statsu"'));
  });
});

describe("the services", () => {
  it("are ready while every node is away. The backups go on, and the launch waits for a node", async () => {
    const idle = await start({ OPS_COMMAND: "idle", DATABASE_URL: `postgresql://postgres@127.0.0.1:${nodePort}/away` });
    const autopilot = await start({ OPS_COMMAND: "autopilot" });
    await Promise.all([idle.isReady(), autopilot.isReady()]);
    await vi.waitFor(async () => {
      expect(await runs()).toContainEqual(expect.objectContaining({ command: "backup", passed: true }));
    }, PATIENCE);
    const steps = () => database.db.select({ id: launchSteps.id }).from(launchSteps);
    expect(await steps()).toEqual([]);
    await startNode(CHAIN_ID);
    await vi.waitFor(async () => expect(await steps()).toEqual([{ id: "T1" }]), PATIENCE);
    for (const container of [idle, autopilot]) {
      container.terminate();
      expect(await container.exit).toBe(0);
    }
  });

  it("tell people that the database is away, although the autopilot can't begin without it", async () => {
    await startNode(CHAIN_ID);
    const messages: string[] = [];
    const chat = createServer(async (request, response) => {
      messages.push(((await json(request)) as { readonly text: string }).text);
      response.writeHead(204).end();
    }).listen(0, "127.0.0.1");
    servers.push(chat);
    await once(chat, "listening");
    // The two processes before this one have found the same.
    const since = new Date(Date.now() - 600_000).toISOString();
    const outages = { database: { looks: 2, since, toldAt: null } };
    writeFileSync(join(folder, "watch.json"), JSON.stringify({ lookedAt: Date.now() - 300_000, outages }));
    const autopilot = await start({
      OPS_COMMAND: "autopilot",
      DATABASE_URL: `postgresql://postgres@127.0.0.1:${await freePort()}/away`,
      ALERT_WEBHOOK_URL: `http://127.0.0.1:${(chat.address() as AddressInfo).port}`,
    });
    await vi.waitFor(() => expect(messages).toHaveLength(1), PATIENCE);
    expect(messages[0]).toContain("SERVICE_DOWN in staging. service: database, reason: It doesn't answer");
    expect(messages[0]).toContain(since);
    autopilot.terminate();
    expect(await autopilot.exit).toBe(0);
  });

  it("end before they are ready when their node belongs to another network", async () => {
    await startNode(1);
    for (const OPS_COMMAND of ["idle", "autopilot"]) {
      const container = await start({ OPS_COMMAND });
      let running = true;
      const code = container.exit.finally(() => {
        running = false;
      });
      const answers = new Set<number>();
      while (running) answers.add(await container.readyz());
      expect({ code: await code, answers: [...answers] }).toEqual({ code: 1, answers: [0] });
      await container.says(`RPC_URLS_A is on chain 1, not on ${CHAIN_ID}`);
    }
  });
});
