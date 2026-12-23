// Changes the contracts in small, harmful ways and checks that the tests notice each one.
//   node contracts/script/mutate.mjs [parallel jobs] [part/parts]
import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const LOCKS = "src/KirealLocks.sol";
const MATH = "src/KirealMath.sol";
const REPORTS = "src/KirealReports.sol";
const VESTING = "src/VestingMath.sol";
/** What is wrong, the file, the original text (it must occur exactly once) and its replacement. */
const mutations = [
  ["Tokens vest one second before the cliff", VESTING, "timestamp < cliff ||", "uint256(timestamp) + 1 < cliff ||"],
  ["The last second pays nothing extra", VESTING, "elapsed >= duration", "elapsed > uint256(duration) + 1"],
  ["Vesting ignores the cliff", VESTING, "timestamp < cliff || ", ""],
  ["A released amount is never recorded", LOCKS, "l.released += amount;", ""],
  ["The debt isn't reduced", LOCKS, "lockedOf[l.token] -= amount;", ""],
  [
    "A transfer that moves nothing counts as a release",
    LOCKS,
    "if (token.balanceOf(address(this)) >= before) {",
    "if (before == type(uint256).max) {",
  ],
  [
    "A token that rounds can't leave",
    LOCKS,
    "if (token.balanceOf(address(this)) >= before) {",
    "if (token.balanceOf(address(this)) > before - amount) {",
  ],
  ["New tokens pay the older locks", LOCKS, "if (before < owed) revert UnsupportedToken();", ""],
  [
    "Anyone who releases gets the tokens",
    LOCKS,
    "safeTransfer(l.beneficiary, amount)",
    "safeTransfer(msg.sender, amount)",
  ],
  [
    "releaseMany pays whoever made the lock",
    LOCKS,
    "if (_release(lockIds[i]) != 0) ++releasedCount;",
    `Lock storage l = _existing(lockIds[i]);
            address right = l.beneficiary;
            l.beneficiary = l.creator;
            if (_release(lockIds[i]) != 0) ++releasedCount;
            l.beneficiary = right;`,
  ],
  ["Anyone can move a lock to another address", LOCKS, "if (msg.sender != l.beneficiary) revert NotBeneficiary();", ""],
  ["A fixed lock can change hands", LOCKS, "if (!l.transferable) revert NotTransferable();", ""],
  ["Anyone can accept a lock", LOCKS, "if (msg.sender != pendingBeneficiary[lockId]) revert NotBeneficiary();", ""],
  ["An accepted offer can be used again", LOCKS, "delete pendingBeneficiary[lockId];", ""],
  [
    "Tokens with a transfer fee are accepted",
    LOCKS,
    "if (IERC20(token).balanceOf(address(this)) != before + sum) revert UnsupportedToken();",
    "",
  ],
  [
    "create can be entered again",
    LOCKS,
    "Schedule[] calldata schedules) external nonReentrant",
    "Schedule[] calldata schedules) external",
  ],
  [
    "release can be entered again",
    LOCKS,
    "function release(uint256 lockId) external nonReentrant",
    "function release(uint256 lockId) external",
  ],
  ["releaseMany can be entered again", LOCKS, "lockIds) external nonReentrant", "lockIds) external"],
  ["101 locks fit in one call", LOCKS, "MAX_BATCH = 100", "MAX_BATCH = 101"],
  [
    "The next lock overwrites the last one",
    LOCKS,
    "lockCount = firstLockId + n - 1;",
    "lockCount = firstLockId + n - 2 + (n == 1 ? 1 : 0);",
  ],
  ["Only the last amount is collected", LOCKS, "sum += schedules[i].amount;", "sum = schedules[i].amount;"],
  [
    "A lock may start too far back",
    LOCKS,
    "uint256(s.start) + MAX_PAST_START < block.timestamp",
    "uint256(s.start) + MAX_PAST_START + 1 < block.timestamp",
  ],
  [
    "The cliff may be after the end",
    LOCKS,
    "s.cliff > uint256(s.start) + s.duration",
    "s.cliff > uint256(s.start) + s.duration + 1",
  ],
  ["The lock contract can be the beneficiary", LOCKS, " || s.beneficiary == address(this)", ""],
  [
    "releasable forgets what was paid",
    LOCKS,
    "return vestedAt(lockId, _now()) - _locks[lockId].released;",
    "return vestedAt(lockId, _now());",
  ],
  ["The wrong index is reported", LOCKS, "_checkSchedule(schedules[i], i);", "_checkSchedule(schedules[i], i + 1);"],
  ["mulDivUp rounds down", MATH, "return FullMath.mulDivRoundingUp(a, b, d);", "return FullMath.mulDiv(a, b, d);"],
  [
    "A buy rounds its fee down",
    MATH,
    "fee = FullMath.mulDivRoundingUp(ethIn, feeBps, BPS);",
    "fee = FullMath.mulDiv(ethIn, feeBps, BPS);",
  ],
  ["A curve buys back more than it sold", MATH, "if (newY > k / x0) revert ExceedsCirculating();", ""],
  ["Selling too much gives another reason", MATH, "revert ExceedsCirculating();", "revert InvalidInput();"],
  [
    "A step that is refused gives another reason",
    MATH,
    "feePips >= PIPS) revert InvalidInput();",
    "feePips >= PIPS) revert ExceedsCirculating();",
  ],
  ["Reserves round in the trader's favor", MATH, "(a - 1) / b + 1", "a / b"],
  ["A step without input fails", MATH, "if (amountRemaining == 0) {", "if (amountRemaining == type(uint256).max) {"],
  ["A later anchor replaces the first", REPORTS, "if (first) firstAnchor", "firstAnchor"],
  ["One account can anchor twice", REPORTS, "if (hasAnchored[reportHash][msg.sender]) revert AlreadyAnchored();", ""],
  ["An empty hash can be anchored", REPORTS, "reportHash == bytes32(0) || ", ""],
];

const project = join(dirname(fileURLToPath(import.meta.url)), "..");
const jobs = Number(process.argv[2]) || 4;
const [part, parts] = (process.argv[3] ?? "1/1").split("/").map(Number);
const mine = mutations.filter((_, i) => i % parts === part - 1);
const base = mkdtempSync(join(tmpdir(), "mutants-"));
// The tests read ../engine/vectors, so keep the same folders around each copy.
const run = (cwd, args) =>
  new Promise((done) => {
    // Left alone, forge starts a thread for each core of the host. A shared machine can run out of them, and then a
    // change looks as if no test had noticed it.
    const child = spawn("forge", ["-j", "2", ...args], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, FOUNDRY_FUZZ_RUNS: "500" },
    });
    const chunks = [];
    child.stdout.on("data", (d) => chunks.push(d));
    child.stderr.on("data", (d) => chunks.push(d));
    child.on("close", (code) => done({ code, text: Buffer.concat(chunks).toString() }));
  });

/** The names of the tests that failed. The reason in brackets can contain brackets itself. */
const failures = (text) => [...text.matchAll(/^\[FAIL.*\] (\w+)\(/gm)].map((m) => m[1]);

async function check([what, file, from, to], index) {
  const root = join(base, String(index));
  const copy = join(root, "contracts");
  cpSync(project, copy, {
    recursive: true,
    filter: (p) => !/[\\/](lib|deps|out|cache|node_modules|artifacts|broadcast)$/.test(p),
  });
  for (const name of ["lib", "deps", "test/artifacts"]) symlinkSync(join(project, name), join(copy, name));
  symlinkSync(join(project, "../engine"), join(root, "engine"));
  const source = readFileSync(join(copy, file), "utf8");
  if (source.split(from).length !== 2)
    return { what, caught: false, note: "the original text doesn't occur exactly once" };
  writeFileSync(
    join(copy, file),
    source.replace(from, () => to),
  );
  const build = await run(copy, ["build", "--skip", "script"]);
  if (build.code !== 0) return { what, caught: false, note: `it doesn't compile:\n${build.text.slice(-1500)}` };
  return { what, ...(await notice(copy)) };
}

/** The suites that could notice a change, the fastest one first. */
const suites = [
  ["--no-match-contract", "Parity|Invariant|DeployTest"],
  ["--match-contract", "MathParityTest"],
  ["--match-contract", "LocksInvariantPart1Test"],
];
async function notice(folder) {
  for (const which of suites) {
    const test = await run(folder, ["test", ...which]);
    const failed = failures(test.text);
    if (test.code !== 0 && failed.length > 0) return { caught: true, note: [...new Set(failed)].join(", ") };
    if (test.code !== 0) return { caught: false, note: `the tests didn't run:\n${test.text.slice(-1500)}` };
  }
  return { caught: false, note: "every test still passes" };
}

if (spawnSync("forge", ["--version"]).status !== 0) throw new Error("forge isn't installed");
// Tests that already fail would seem to catch everything.
const clean = await notice(project);
if (clean.note !== "every test still passes") throw new Error(`The unchanged contracts don't pass: ${clean.note}`);

const results = [];
let next = 0;
await Promise.all(
  Array.from({ length: jobs }, async () => {
    while (next < mine.length) {
      const index = next++;
      const result = await check(mine[index], index).catch((error) => ({
        what: mine[index][0],
        caught: false,
        note: String(error),
      }));
      results.push(result);
      console.log(`${result.caught ? "caught  " : "SURVIVED"} ${result.what}: ${result.note}`);
      rmSync(join(base, String(index)), { recursive: true, force: true });
    }
  }),
);
rmSync(base, { recursive: true, force: true });
const caught = results.filter((r) => r.caught).length;
console.log(`${caught} of ${results.length} mutations caught`);
if (caught !== mine.length) process.exit(1);
