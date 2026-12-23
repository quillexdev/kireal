// Publishes the second engine as a GitHub Release: node scripts/engine-release.mjs
// The workbench builds and checks it. This computer only uploads the result and writes engine/release.json, which the
// reporter's Dockerfile reads.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

const REPO = "quillexdev/kireal";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const run = (command, args) => execFileSync(command, args, { encoding: "utf8" }).trim();

// It keeps all of the workbench busy for some minutes, so other jobs go first.
const { status, stdout } = spawnSync(
  process.execPath,
  ["scripts/wb.mjs", "--timeout", "900", "--lines", "100000", "nice -n 10 node engine/rust/release.mjs"],
  { encoding: "utf8", maxBuffer: 2 ** 28, stdio: ["ignore", "pipe", "inherit"] },
);
const [all, packed] = /^RELEASE\n([\w+/=\n]+)\nEND$/m.exec(stdout) ?? [];
console.log(all ? stdout.replace(all, "") : stdout);
if (status !== 0 || !packed) throw new Error("The checks didn't pass, so nothing was published");

const { verdict, binary } = JSON.parse(gunzipSync(Buffer.from(packed, "base64")).toString());
const engine = Buffer.from(binary, "base64");
if (sha256(engine) !== verdict.engineSha256) throw new Error("The binary was damaged on its way here");

const tag = `engine-v${verdict.version}`;
const folder = `.run/${tag}`;
const verdictText = `${JSON.stringify(verdict, null, 2)}\n`;
mkdirSync(folder, { recursive: true });
writeFileSync(`${folder}/kireal_engine`, engine);
writeFileSync(`${folder}/verdict.json`, verdictText);
const sums = `${verdict.engineSha256}  kireal_engine\n${sha256(verdictText)}  verdict.json\n`;
writeFileSync(`${folder}/SHA256SUMS`, sums);
const notes = `Kireal's second engine, a static program for Linux on x86-64. It reads a \`kireal-snapshot,1\` file from standard input and writes the \`kireal-result,1\` file to standard output.

Built from ${verdict.sourceCommit}. The same source gives the same binary:

\`\`\`
${sums}\`\`\``;
// A published version never changes. A new binary needs a new version in Cargo.toml.
run("gh", [
  "release",
  "create",
  tag,
  ...["kireal_engine", "verdict.json", "SHA256SUMS"].map((name) => `${folder}/${name}`),
  ...[
    "--repo",
    REPO,
    "--target",
    verdict.sourceCommit,
    "--title",
    `Second engine ${verdict.version}`,
    "--notes",
    notes,
  ],
]);
const url = (name) => `https://github.com/${REPO}/releases/download/${tag}/${name}`;
const release = {
  version: verdict.version,
  level: verdict.level,
  sourceCommit: verdict.sourceCommit,
  engine: { url: url("kireal_engine"), sha256: verdict.engineSha256 },
  verdict: { url: url("verdict.json"), sha256: sha256(verdictText) },
};
writeFileSync("engine/release.json", `${JSON.stringify(release, null, 2)}\n`);
// The status page shows it. A test compares it with the hash above.
writeFileSync("engine/verdict.json", verdictText);
console.log(`Published https://github.com/${REPO}/releases/tag/${tag}\n${JSON.stringify(release, null, 2)}`);
