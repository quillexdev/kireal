import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keccak256 } from "viem";
import { afterEach, beforeEach, expect, it } from "vitest";
import { requireTestedCode } from "./artifacts.ts";

const CODE = { KirealMath: "0x6001", KirealLocks: "0x6002", KirealReports: "0x6003" } as const;

let folder: string;
const write = (file: string, value: unknown) => writeFileSync(join(folder, file), JSON.stringify(value));
const build = (name: string, code: string) => {
  mkdirSync(join(folder, "out", `${name}.sol`), { recursive: true });
  const object = { abi: [], bytecode: { object: "0x" }, deployedBytecode: { object: code } };
  write(`out/${name}.sol/${name}.json`, object);
};
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "artifacts-"));
  for (const [name, code] of Object.entries(CODE)) build(name, code);
  write("code.json", Object.fromEntries(Object.entries(CODE).map(([name, code]) => [name, keccak256(code)])));
});
afterEach(() => rmSync(folder, { recursive: true }));

it("lets an image deploy the contracts that were tested", () => {
  expect(() => requireTestedCode(folder)).not.toThrow();
});

it("stops an image in which one of them is another one", () => {
  build("KirealReports", "0x6004");
  expect(() => requireTestedCode(folder)).toThrow("The KirealReports in this image isn't the one that was tested");
});

it("stops if nobody has written down what was tested", () => {
  write("code.json", {});
  expect(() => requireTestedCode(folder)).toThrow("The KirealMath in this image isn't the one that was tested");
  rmSync(join(folder, "code.json"));
  expect(() => requireTestedCode(folder)).toThrow("code.json");
});
