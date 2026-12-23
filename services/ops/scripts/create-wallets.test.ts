// Runs a copy of the script in a folder of its own, with a program that stands in for Railway's. Every key is made up.
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Address, getContractAddress, type Hex } from "viem";
import { mnemonicToAccount, privateKeyToAddress } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const NAMES = ["DEPLOYER_PRIVATE_KEY", "TEST_INFRA_PRIVATE_KEY", "TEST_MNEMONIC"] as const;

type Name = (typeof NAMES)[number];

interface Railway {
  /** What `ops` has in staging. */
  readonly variables: Readonly<Record<string, { readonly value: string; readonly isSealed: boolean }>>;
  /** Every call, without what came through stdin. */
  readonly calls: readonly string[];
  /** Every value that has ever been set. */
  readonly keys: readonly string[];
  /** This many calls still work. After that, none does. */
  readonly working?: number;
  /** Stores this, whatever it's told to. */
  readonly stores?: string;
  /** How many more times it lists variables as they were after they have been sealed. */
  readonly delay?: number;
}
/** It repeats in its errors what it was told, as other programs may do. */
const PROGRAM = `#!${process.execPath}
const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const file = join(__dirname, "railway.json");
const state = JSON.parse(readFileSync(file, "utf8"));
const input = readFileSync(0, "utf8");
const call = process.argv.slice(2).join(" ");
state.calls.push(call);
const [, name] = /^variable set (\\w+) --stdin --service ops --environment staging --skip-deploys$/.exec(call) ?? [];
let answer = "";
let isRefused = false;
if (state.working === 0) isRefused = true;
else if (call === "variable list --service ops --environment staging --json") {
  const entries = Object.entries(state.variables);
  if (state.sealing && state.delay > 0) state.delay--;
  else if (state.sealing) {
    for (const entry of entries) entry[1].isSealed ||= state.sealing.includes(entry[0]);
    delete state.sealing;
  }
  answer = JSON.stringify(Object.fromEntries(entries.map(([key, { value, isSealed }]) => [key, isSealed ? null : value])));
} else if (name) {
  state.keys.push(input);
  state.variables[name] = { value: state.stores ?? input, isSealed: state.variables[name]?.isSealed ?? false };
} else if (/^api --compact --file \\S+ --variables @-$/.test(call)) {
  const { e, p } = JSON.parse(input);
  const { variables } = p.services["df5b4c25-e7a1-459f-9637-dd5e59db0cf2"];
  if (e !== "03446bb1-8313-4ae3-8ac3-26cf1afefafa") isRefused = true;
  else state.sealing = Object.keys(variables).filter((key) => variables[key].isSealed);
} else isRefused = true;
if (state.working > 0) state.working--;
writeFileSync(file, JSON.stringify(state));
if (isRefused) console.error("Can't do this: " + call + " " + input);
else process.stdout.write(answer);
process.exitCode = isRefused ? 1 : 0;
`;

const folders: string[] = [];
afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

/** The folders that the script uses, somewhere else. Each test has its own, so they can all run at the same time. */
class Computer {
  private readonly folder = mkdtempSync(join(tmpdir(), "create-wallets-"));

  constructor(like?: Computer) {
    folders.push(this.folder);
    if (like) cpSync(like.folder, this.folder, { recursive: true });
    else this.prepare();
  }
  private prepare(): void {
    for (const folder of ["services/ops/scripts", "deployments", "programs", ".run/wallets/node_modules"]) {
      mkdirSync(this.path(folder), { recursive: true });
    }
    const script = fileURLToPath(new URL("create-wallets.mjs", import.meta.url));
    copyFileSync(script, this.path("services/ops/scripts/create-wallets.mjs"));
    this.write(".run/wallets/package.json", {});
    const viem = dirname(createRequire(import.meta.url).resolve("viem/package.json"));
    symlinkSync(viem, this.path(".run/wallets/node_modules/viem"));
    this.write("deployments/environments.json", { production: { treasury: "0x1" } });
    writeFileSync(this.path("programs/railway"), PROGRAM, { mode: 0o755 });
    this.write("programs/railway.json", { variables: {}, calls: [], keys: [] });
  }

  path = (name: string) => join(this.folder, name);
  read = (name: string) => readFileSync(this.path(name), "utf8");
  write = (name: string, value: unknown) => writeFileSync(this.path(name), JSON.stringify(value));
  /** The names of all files in .secrets. */
  get secrets(): readonly string[] {
    return readdirSync(this.path(".secrets")).sort();
  }
  /** The public addresses. */
  get published() {
    return JSON.parse(this.read("deployments/environments.json"));
  }
  get railway(): Railway {
    return JSON.parse(this.read("programs/railway.json"));
  }
  change = (changes: Partial<Railway>) => this.write("programs/railway.json", { ...this.railway, ...changes });
  keyOf = (name: Name) => this.railway.variables[name]?.value ?? "";
  get keys(): readonly string[] {
    return NAMES.map(this.keyOf);
  }
  get areSealed(): boolean {
    return NAMES.every((name) => this.railway.variables[name]?.isSealed);
  }

  /** No key may ever be seen, whether the script succeeds or not. */
  async run(...args: string[]): Promise<{ readonly code: number; readonly said: string }> {
    this.change({ calls: [] });
    const child = spawn(process.execPath, [this.path("services/ops/scripts/create-wallets.mjs"), ...args], {
      cwd: this.folder,
      env: { PATH: `${this.path("programs")}:/usr/bin:/bin`, HOME: this.folder },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let said = "";
    for (const stream of [child.stdout, child.stderr]) {
      stream.on("data", (data: Buffer) => {
        said += data;
      });
    }
    const [code] = await once(child, "close");
    const { keys, calls } = this.railway;
    const files = readdirSync(this.folder, { recursive: true, withFileTypes: true })
      .filter((file) => file.isFile() && file.name !== "railway.json" && !file.parentPath.includes("node_modules"))
      .map((file) => readFileSync(join(file.parentPath, file.name), "utf8"));
    for (const key of keys) expect([said, ...calls, ...files].some((text) => text.includes(key))).toBe(false);
    return { code, said };
  }
  async succeed(...args: string[]): Promise<void> {
    const { code, said } = await this.run(...args);
    expect(code, said).toBe(0);
  }

  /** What must be true in the end: Railway, the backup and the public file are about the same wallets. */
  async expectFinished(): Promise<void> {
    expect(this.areSealed).toBe(true);
    const [treasury, testInfra] = (["DEPLOYER_PRIVATE_KEY", "TEST_INFRA_PRIVATE_KEY"] as const).map((name) =>
      privateKeyToAddress(this.keyOf(name) as Hex),
    ) as [Address, Address];
    const testWallets = [0, 9].map((addressIndex) => mnemonicToAccount(this.keyOf("TEST_MNEMONIC"), { addressIndex }));
    const { staging, production } = this.published;
    expect(staging).toMatchObject({
      treasury: treasury.toLowerCase(),
      locks: getContractAddress({ from: treasury, nonce: 1n }).toLowerCase(),
      testInfra: testInfra.toLowerCase(),
    });
    const [first, last] = testWallets.map(({ address }) => address.toLowerCase());
    expect([staging.testWallets[0], staging.testWallets.at(-1)]).toEqual([first, last]);
    expect(production).toEqual({ treasury: "0x1" });
    expect(this.secrets).not.toContain("staging.unfinished");
    // This only reads the backup.
    this.write("deployments/environments.json", { production });
    await this.succeed("--addresses", "staging");
    expect(this.published).toEqual({ staging, production });
  }
}

/** What the tests start with: staging has no wallets yet, or it has them already. */
let empty: Computer;
let finished: Computer;
beforeAll(async () => {
  empty = new Computer();
  finished = new Computer(empty);
  await finished.succeed("staging");
});

describe.concurrent("the wallets of an environment", () => {
  it("are created and sealed, and only their addresses are written down where others can read them", async () => {
    const computer = new Computer(empty);
    computer.change({ delay: 1 });
    await computer.succeed("staging");
    await computer.expectFinished();
    expect(computer.secrets).toEqual(["staging.password.txt", "staging.wallets.enc"]);
    const modes = [".secrets", ".secrets/staging.password.txt", ".secrets/staging.wallets.enc"].map(
      (name) => statSync(computer.path(name)).mode & 0o777,
    );
    expect(modes).toEqual([0o700, 0o600, 0o600]);
  });

  it("stay as they are until somebody asks for new ones", async () => {
    const computer = new Computer(finished);
    const { variables } = computer.railway;
    const { code, said } = await computer.run("staging");
    expect(code).toBe(1);
    expect(said).toContain("staging already has its wallets");
    expect(said).not.toContain("Start this again");
    expect(computer.railway.variables).toEqual(variables);
    expect(computer.secrets).toEqual(["staging.password.txt", "staging.wallets.enc"]);
  });

  it("are replaced by --rotate although nobody can read the old ones, whose backup stays", async () => {
    const computer = new Computer(finished);
    const { keys, published } = computer;
    const [password, backup] = computer.secrets.map((name) => computer.read(`.secrets/${name}`));
    await computer.succeed("--rotate", "staging");
    await computer.expectFinished();
    for (const key of computer.keys) expect(keys).not.toContain(key);
    expect(computer.published.staging.treasury).not.toBe(published.staging.treasury);
    const [old] = readdirSync(computer.path(".secrets/old"));
    expect(computer.read(`.secrets/old/${old}/staging.password.txt`)).toBe(password);
    expect(computer.read(`.secrets/old/${old}/staging.wallets.enc`)).toBe(backup);
  });

  it("stay as they are if their backup can't be put away, and nobody is told that new ones are on their way", async () => {
    const computer = new Computer(finished);
    const { railway, secrets } = computer;
    computer.write(".secrets/old", "This is in the way");
    const { code, said } = await computer.run("--rotate", "staging");
    expect(code).toBe(1);
    expect(said).not.toContain("Start this again");
    expect(computer.railway.variables).toEqual(railway.variables);
    rmSync(computer.path(".secrets/old"));
    expect(computer.secrets).toEqual(secrets);
    await computer.succeed("--rotate", "staging");
    await computer.expectFinished();
    expect(computer.keyOf("TEST_MNEMONIC")).not.toBe(railway.variables.TEST_MNEMONIC?.value);
  });

  it.each([
    { from: "nothing", args: ["staging"] },
    { from: "old ones", args: ["--rotate", "staging"] },
  ])("are created from $from although a run that was killed has left a password without its backup", async (killed) => {
    const computer = new Computer(killed.from === "nothing" ? empty : finished);
    mkdirSync(computer.path(".secrets"), { recursive: true });
    rmSync(computer.path(".secrets/staging.wallets.enc"), { force: true });
    computer.write(".secrets/staging.password.txt", "a password");
    await computer.succeed(...killed.args);
    await computer.expectFinished();
    const [old] = readdirSync(computer.path(".secrets/old"));
    expect(readdirSync(computer.path(`.secrets/old/${old}`))).toEqual(["staging.password.txt"]);
  });

  // The calls are: list, set three times, list to compare, seal, and list to see that they're sealed.
  it.each([
    { from: "nothing", args: ["staging"], working: 2 },
    { from: "nothing", args: ["staging"], working: 5 },
    { from: "old ones", args: ["--rotate", "staging"], working: 1 },
    { from: "old ones", args: ["--rotate", "staging"], working: 2 },
    { from: "old ones", args: ["--rotate", "staging"], working: 5 },
    { from: "old ones", args: ["--rotate", "staging"], working: 6 },
  ])("are finished by a second run if the way there from $from stops after call $working", async (stop) => {
    const computer = new Computer(stop.from === "nothing" ? empty : finished);
    const { keys, published } = computer;
    computer.change({ working: stop.working });
    const { code, said } = await computer.run(...stop.args);
    expect(code).toBe(1);
    expect(said).toContain("staging isn't finished. Start this again without --rotate");
    expect(computer.published).toEqual(published);
    computer.change({ working: undefined });
    await computer.succeed("staging");
    await computer.expectFinished();
    for (const key of computer.keys) expect(keys).not.toContain(key);
  });

  /** All of them are there. Only the variables themselves say that something is missing. */
  async function withOpenKeys(): Promise<Computer> {
    const computer = new Computer(empty);
    computer.change({ working: 5 });
    await computer.run("staging");
    computer.change({ working: undefined });
    rmSync(computer.path(".secrets/staging.unfinished"));
    expect(computer.keys).not.toContain("");
    expect(computer.areSealed).toBe(false);
    return computer;
  }

  it("are sealed as they are if anybody can still read them", async () => {
    const computer = await withOpenKeys();
    await computer.succeed("staging");
    expect(computer.railway.calls.filter((call) => call.startsWith("variable set"))).toEqual([]);
    await computer.expectFinished();
  });

  it("stay open if one of them isn't in the backup, because nobody could find that out later", async () => {
    const computer = await withOpenKeys();
    const TEST_MNEMONIC = { value: "something else", isSealed: false };
    computer.change({ variables: { ...computer.railway.variables, TEST_MNEMONIC } });
    const { code, said } = await computer.run("staging");
    expect(code).toBe(1);
    expect(said).toContain("Railway has another TEST_MNEMONIC of staging than the backup");
    rmSync(computer.path(".secrets/staging.wallets.enc"));
    expect((await computer.run("staging")).said).toContain("there's no backup of it");
    expect(computer.areSealed).toBe(false);
    expect(computer.published.staging).toBeUndefined();
    expect(computer.secrets).toEqual(["staging.password.txt"]);
  });

  it("aren't sealed if Railway has stored something else", async () => {
    const computer = new Computer(empty);
    computer.change({ stores: "something else" });
    const { code, said } = await computer.run("staging");
    expect(code).toBe(1);
    expect(said).toContain(`Railway has another ${NAMES.join(", ")} of staging than the backup`);
    expect(computer.areSealed).toBe(false);
  });
});
