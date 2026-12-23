import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Log } from "@kireal/service-shared/log";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OpsContext } from "../context.ts";
import { contractsVerify } from "./contracts-verify.ts";

const contracts = { math: `0x${"1".repeat(40)}`, locks: `0x${"2".repeat(40)}`, reports: `0x${"3".repeat(40)}` };

let folder: string;
let context: OpsContext;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "contracts-verify-"));
  for (const name of ["KirealMath", "KirealLocks", "KirealReports"]) {
    mkdirSync(join(folder, "contracts/out", `${name}.sol`), { recursive: true });
    const artifact = { metadata: { compiler: { version: "0.8.30+commit.73712a01" } } };
    writeFileSync(join(folder, "contracts/out", `${name}.sol`, `${name}.json`), JSON.stringify(artifact));
  }
  const log = { debug() {}, info() {}, warn() {}, error() {} } as unknown as Log;
  const env = { APP_ENV: "staging", CONTRACTS_DIR: join(folder, "contracts"), DATA_DIR: join(folder, "data") };
  context = { contracts, env, log } as unknown as OpsContext;
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true });
});

/** Puts a script in the place of Foundry. */
function forgeIs(script: string): void {
  mkdirSync(join(folder, "programs"), { recursive: true });
  writeFileSync(join(folder, "programs/forge"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  vi.stubEnv("PATH", `${join(folder, "programs")}:${process.env.PATH}`);
}

it("--standard-json writes what an explorer's form asks for, and publishes nothing", async () => {
  // Like the real one, but it also warns about something. With other arguments, it would send the source somewhere.
  forgeIs(`[ "$1 $4 $#" = "verify-contract --show-standard-json-input 4" ] || exit 1
echo "Warning: a new version {1.12} is out" >&2
echo '{"language":"Solidity","sources":{"'"$3"'":{"content":"// '"$2"'"}},"settings":{}}'`);
  const { passed, summary } = await contractsVerify(context, ["--standard-json"]);
  const about = { compiler: "v0.8.30+commit.73712a01", license: "MIT" };
  const formOf = (name: string, address: string) => ({
    ...about,
    ...{ address, contract: `src/${name}.sol:${name}`, file: join(folder, "data/sources", `${name}.json`) },
  });
  const forms = [
    formOf("KirealMath", contracts.math),
    formOf("KirealLocks", contracts.locks),
    formOf("KirealReports", contracts.reports),
  ];
  expect({ passed, summary }).toEqual({ passed: true, summary: { forms } });
  for (const { address, contract, file } of forms) {
    const sources = { [contract]: { content: `// ${address}` } };
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ language: "Solidity", sources, settings: {} });
  }
});

it("--standard-json says so if Foundry prints something else", async () => {
  for (const answer of ['{"error":"no such contract"}', "Nothing to do"]) {
    forgeIs(`echo '${answer}'`);
    const message = `Foundry has no source of KirealMath for the form. It says: ${answer}`;
    await expect(contractsVerify(context, ["--standard-json"])).rejects.toThrow(message);
  }
  expect(existsSync(join(folder, "data/sources/KirealMath.json"))).toBe(false);
});

it("a mistyped option publishes nothing", async () => {
  await expect(contractsVerify(context, ["--standard-jsno"])).rejects.toThrow("Usage: contracts-verify");
});
