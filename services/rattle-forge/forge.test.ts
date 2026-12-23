import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("forge.sh", import.meta.url));
const commit = /^COMMIT=(\w{40})$/m.exec(readFileSync(script, "utf8"))?.[1];
/** What the download of Bazelisk brings in these tests. It leaves a trace when it runs. */
const BAZEL = '#!/bin/bash\ntouch "$FORGE_ROOT/bazel-ran"\nif [ "$1" = run ]; then cat; fi\n';

let folder = "";
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "forge-"));
});
afterEach(() => rmSync(folder, { recursive: true }));

function program(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}
interface Machine {
  readonly cores?: number;
  readonly gib?: number;
  /** What the clone of Rattle has as its bootstrap. */
  readonly bootstrap?: string;
  /** More lines for the script, such as another hash or limit. */
  readonly more?: string;
}
/** Runs the real script on a machine that doesn't exist, with made-up programs in place of all that it downloads. */
function forge({
  cores = 12,
  gib = 32,
  bootstrap = "mkdir -p build/rattle && echo tool > build/rattle/tool",
  more = "",
}: Machine = {}) {
  const programs = join(folder, "programs");
  program(join(folder, "bazel"), BAZEL);
  program(join(folder, "bootstrap.sh"), `#!/bin/bash\n${bootstrap}\n`);
  program(join(programs, "rustup-init"), "#!/bin/bash\n");
  program(join(programs, "rustup"), "#!/bin/bash\n");
  program(join(programs, "curl"), `#!/bin/bash\nwhile [ "$1" != -o ]; do shift; done\ncp "${folder}/bazel" "$2"\n`);
  program(
    join(programs, "git"),
    `#!/bin/bash
if [ "$1" = clone ]; then mkdir -p "\${@: -1}"/{antt,rattle} && cp "${folder}/bootstrap.sh" "\${@: -1}/rattle/"; fi
if [ "$3" = rev-parse ]; then echo ${commit}; fi
`,
  );
  const lines = `source "${script}"
cgroup_memory() { echo $(( ${gib} * 1073741824 )); }
cgroup_cpus() { echo ${cores}; }
cpu_flags() { echo "flags : fpu avx2 bmi2 fma"; }
BAZELISK_SHA256=$(sha256sum "${folder}/bazel" | cut -d' ' -f1)
${more}
main`;
  const env = { PATH: `${programs}:${process.env.PATH}`, FORGE_ROOT: folder };
  const { status, stdout, stderr } = spawnSync("bash", ["-c", lines], { env, encoding: "utf8", timeout: 60_000 });
  return { status, output: stdout + stderr };
}
const isDone = (step: string) => existsSync(join(folder, "marks", step));

describe("the build of the Rattle toolchain", () => {
  it.each([
    [{ cores: 11, gib: 64 }, false],
    [{ cores: 64, gib: 19 }, false],
    [{ cores: 12, gib: 20 }, true],
    [{ cores: 12, gib: 32 }, true],
  ])("only starts with 12 cores and 20 GiB of memory: %j", (machine, starts) => {
    const { status, output } = forge(machine);
    expect(status).toBe(0);
    expect(output.includes("start rustup"), output).toBe(starts);
    expect(output).toContain(starts ? "RESULT: TOOLCHAIN" : "RESULT: L0. This machine can't build the toolchain.");
  });

  it("also runs on a machine that gets it through SSH, where it isn't a file", () => {
    const lines = readFileSync(script, "utf8").trimEnd().split("\n");
    lines.splice(-1, 0, "cgroup_cpus() { echo 1; }");
    const env = { PATH: process.env.PATH, FORGE_ROOT: folder };
    const { status, stdout } = spawnSync("bash", ["-s"], { input: `${lines.join("\n")}\n`, env, encoding: "utf8" });
    expect([status, stdout]).toEqual([0, expect.stringMatching(/machine: 1 vCPU.*RESULT: L0\. This machine/s)]);
  });

  it("goes on where it stopped, and keeps the toolchain with its hashes", () => {
    const first = forge({ bootstrap: "echo no space left; exit 3" });
    expect(first).toMatchObject({ status: 3, output: expect.stringContaining("no space left") });
    expect([isDone("musl"), isDone("bootstrap")]).toEqual([true, false]);
    rmSync(join(folder, "marks", "source"));
    const second = forge();
    expect(second).toMatchObject({ status: 0, output: expect.stringMatching(/skip musl.*RESULT: TOOLCHAIN/s) });
    expect(readFileSync(join(folder, "toolchain", "SHA256SUMS"), "utf8")).toMatch(/^\w{64} {2}rattle\/tool\n$/);
  });

  it("tries only once on a machine with less memory than the bootstrap needs", () => {
    expect(forge({ gib: 24, bootstrap: "exit 1" }).status).toBe(1);
    expect(forge({ gib: 24 })).toMatchObject({
      status: 0,
      output: expect.stringContaining("RESULT: L0. The one attempt"),
    });
  });

  it("never runs a Bazelisk with another hash than the pinned one", () => {
    const { status, output } = forge({ more: `BAZELISK_SHA256=${"0".repeat(64)}` });
    expect(status).not.toBe(0);
    expect(output).toMatch(/bazel\.new: FAILED/);
    expect(isDone("bazelisk")).toBe(false);
    expect(existsSync(join(folder, "bazel-ran"))).toBe(false);
  });

  it("can't be given another version of Bazelisk from outside", () => {
    const pinned = 'source "$1"; echo "$BAZELISK_VERSION $BAZELISK_SHA256 $BOOTSTRAP_LIMIT"';
    const env = { PATH: process.env.PATH, BAZELISK_VERSION: "v0.0.1", BAZELISK_SHA256: "0", BOOTSTRAP_LIMIT: "0" };
    const { stdout } = spawnSync("bash", ["-c", pinned, "test", script], { env, encoding: "utf8" });
    expect(stdout).toMatch(/^v1\.27\.0 [0-9a-f]{64} 43200\n$/);
  });

  it("stops a bootstrap that takes too long, and says why", () => {
    const { status, output } = forge({ bootstrap: "echo building; sleep 50", more: "BOOTSTRAP_LIMIT=1" });
    expect(status).toBe(124);
    expect(output).toMatch(
      /failed bootstrap\nbuilding\n.* The bootstrap was stopped, because it may take 00:00:01 at most\.\n$/,
    );
    expect(isDone("bootstrap")).toBe(false);
  });
});
