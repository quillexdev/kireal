// The variables of the website in its three Vercel projects (docs/11 sections 5 and 7). Run it before a deployment.
//   node scripts/vercel.mjs variables <rehearsal|staging|production>
// Then, from a clean copy of the commit:  vercel deploy --prod --yes --project <project>
// It talks to Vercel and Railway through the signed-in CLIs. The one secret goes from there to here and never on screen.
import { spawnSync } from "node:child_process";
import { remarksOn, siteVariablesOf } from "./variables.mjs";

const PROJECTS = { rehearsal: "kireal-rehearsal", staging: "kireal-staging", production: "kireal" };
const [command, env] = process.argv.slice(2);
const project = PROJECTS[env];
if (command !== "variables" || !project) {
  console.error("Usage: node scripts/vercel.mjs variables <rehearsal|staging|production>");
  process.exit(64);
}

function run(program, args, input) {
  const options = { input, encoding: "utf8", shell: process.platform === "win32", maxBuffer: 1 << 26 };
  const { status, stdout, stderr } = spawnSync(program, args, options);
  // The answer can repeat what was sent, so only the CLI's own complaint is shown.
  if (status !== 0) throw new Error(`${program} ${args.slice(0, 2).join(" ")} failed: ${stderr.trim().slice(0, 500)}`);
  return stdout;
}
/** The same secret that `ops` signs its cookie with. */
function previewSecret() {
  const args = ["ssh", "--service", "ops", "--environment", env, "--", "printenv", "PREVIEW_SECRET"];
  const secret = run("railway", args).trim();
  if (!/^[\w-]{32,}$/.test(secret)) throw new Error("The ops service has no PREVIEW_SECRET");
  return secret;
}

for (const remark of remarksOn(env)) console.log(remark);
const target = ["production"];
const wanted = [
  ...Object.entries(siteVariablesOf(env)).map(([key, value]) => ({ key, value, type: "plain", target })),
  { key: "PREVIEW_SECRET", value: previewSecret(), type: "sensitive", target },
];
const place = `/v10/projects/${project}/env`;
const known = JSON.parse(run("vercel", ["api", place, "--raw"])).envs;
// Nobody can read a sensitive one, so it's always written again.
const changed = wanted.filter((one) => !known.some((old) => old.key === one.key && old.value === one.value));
// The CLI sends one object at a time, and no lists.
for (const one of changed) {
  run("vercel", ["api", `${place}?upsert=true`, "-X", "POST", "--input", "-", "--raw"], JSON.stringify(one));
}
const extra = known.filter((old) => !wanted.some(({ key }) => key === old.key)).map(({ key }) => key);
console.log(`${project}: set ${changed.map(({ key }) => key).join(", ")}`);
if (extra.length > 0) console.log(`These aren't in scripts/variables.mjs: ${extra.join(", ")}`);
