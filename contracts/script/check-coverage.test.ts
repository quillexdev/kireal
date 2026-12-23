import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { gaps } from "./check-coverage.mjs";

const summary = `Ran 7 test suites in 3.84s (4.96s CPU time): 47 tests passed, 0 failed, 0 skipped (47 total tests)

╭-----------------------+------------------+------------------+-----------------+-----------------╮
| File                  | % Lines          | % Statements     | % Branches      | % Funcs         |
+=================================================================================================+
| lens/TrialSales.sol   | 0.00% (0/59)     | 0.00% (0/91)     | 0.00% (0/20)    | 0.00% (0/9)     |
|-----------------------+------------------+------------------+-----------------+-----------------|
| src/KirealLocks.sol   | 100.00% (65/65)  | 100.00% (98/98)  | 100.00% (13/13) | 100.00% (13/13) |
|-----------------------+------------------+------------------+-----------------+-----------------|
| src/KirealMath.sol    | 100.00% (40/40)  | 100.00% (52/52)  | 100.00% (9/9)   | 100.00% (12/12) |
|-----------------------+------------------+------------------+-----------------+-----------------|
| src/KirealReports.sol | 100.00% (7/7)    | 100.00% (10/10)  | 100.00% (3/3)   | 100.00% (1/1)   |
|-----------------------+------------------+------------------+-----------------+-----------------|
| src/VestingMath.sol   | 100.00% (5/5)    | 100.00% (10/10)  | N/A (0/0)       | 100.00% (1/1)   |
|-----------------------+------------------+------------------+-----------------+-----------------|
| Total                 | 66.48% (117/176) | 65.13% (170/261) | 57.45% (27/47)  | 75.00% (27/36)  |
╰-----------------------+------------------+------------------+-----------------+-----------------╯
`;
const files = ["src/KirealLocks.sol", "src/KirealMath.sol", "src/KirealReports.sol", "src/VestingMath.sol"];

describe("coverage of the contracts", () => {
  it("is complete if every file of contracts/src is, whatever other files say", () => {
    expect(gaps(summary, files)).toEqual([]);
  });

  it("names each number that isn't complete, also one that is rounded up to 100%", () => {
    const less = summary
      .replace("100.00% (13/13) | 100.00% (13/13)", "92.31% (12/13)  | 100.00% (13/13)")
      .replace("100.00% (52/52)", "100.00% (99999/100000)");
    expect(gaps(less, files)).toEqual([
      "src/KirealLocks.sol: 12 of 13 branches",
      "src/KirealMath.sol: 99999 of 100000 statements",
    ]);
  });

  it("doesn't take a missing file or a table that it can't read for a complete one", () => {
    expect(gaps(summary, [...files, "src/New.sol"])).toEqual(["src/New.sol isn't in the summary"]);
    expect(gaps(summary.replace("100.00% (7/7)  ", "100.00%"), files)).toEqual([
      "src/KirealReports.sol: the summary doesn't say how many lines were reached",
    ]);
    expect(gaps("", files)).toHaveLength(files.length);
  });
});

describe("the script", () => {
  const folder = mkdtempSync(join(tmpdir(), "coverage-"));
  afterAll(() => rmSync(folder, { recursive: true }));
  const check = (text: string) => {
    writeFileSync(join(folder, "summary.txt"), text);
    const script = fileURLToPath(new URL("check-coverage.mjs", import.meta.url));
    return spawnSync(process.execPath, [script, join(folder, "summary.txt")], { encoding: "utf8" });
  };

  it("looks at every contract in the folder and ends with 1 if something is missing", () => {
    expect(check(summary)).toMatchObject({ status: 0, stdout: expect.stringContaining("src/VestingMath.sol") });
    const without = check(summary.replace("src/VestingMath.sol", "src/AnotherName.sol"));
    expect(without).toMatchObject({ status: 1, stderr: "PROBLEM src/VestingMath.sol isn't in the summary\n" });
  });
});
