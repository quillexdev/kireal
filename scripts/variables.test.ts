import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const here = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const SECRET = "made-up-secret-for-this-test-0123456789";

/** Stands in for the signed-in CLIs. It writes down what it's asked, and answers like Railway and Vercel. */
const FAKE = `#!/usr/bin/env node
import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
const file = args.includes("--file") ? args[args.indexOf("--file") + 1] : null;
const query = file ? readFileSync(file, "utf8") : "";
const input = file || args.includes("--input") ? JSON.parse(readFileSync(0, "utf8")) : null;
appendFileSync(process.env.ASKED, JSON.stringify({ args, query, input }) + "\\n");
const edges = (nodes) => ({ edges: nodes.map((node) => ({ node })) });
if (args[0] === "ssh") console.log("${SECRET}");
else if (args.includes("--raw")) console.log(JSON.stringify({ envs: [] }));
else if (query.includes("project(id")) {
  const environments = edges(["rehearsal", "staging", "production"].map((name) => ({ id: "env-" + name, name })));
  const services = edges(["api", "indexer", "ops"].map((name) => ({ id: name, name, serviceInstances: edges([]) })));
  console.log(JSON.stringify({ data: { project: { environments, services, volumes: edges([]) } } }));
} else if (query.includes("variables(projectId")) console.log(JSON.stringify({ data: { variables: {} } }));
else console.log(JSON.stringify({ data: {} }));
`;

/** The folder that the owner works in, and the clean copy that is deployed. The first one has moved on since then. */
let [main, copy, old, now] = ["", "", "", ""];
let asked = "";
beforeEach(() => {
  const place = realpathSync(mkdtempSync(join(tmpdir(), "kireal-variables-")));
  main = join(place, "main");
  copy = join(place, "copy");
  asked = join(place, "asked");
  mkdirSync(join(place, "bin"));
  for (const name of ["railway", "vercel"]) writeFileSync(join(place, "bin", name), FAKE, { mode: 0o755 });
  writeFileSync(join(place, "bin/package.json"), '{ "type": "module" }');
  for (const path of ["scripts/railway.mjs", "scripts/variables.mjs", "scripts/vercel.mjs", ".gitignore"]) {
    cpSync(here(path), join(main, path));
  }
  cpSync(here("deployments"), join(main, "deployments"), { recursive: true });
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], {
      cwd: main,
      encoding: "utf8",
    }).trim();
  const commit = (name: string) => {
    git("add", "-A");
    git("commit", "-qm", name);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  old = commit("What is deployed");
  git("worktree", "add", "-q", "--detach", copy);
  writeFileSync(join(main, "later"), "");
  now = commit("What came after it");
});
afterEach(() => rmSync(join(main, ".."), { recursive: true, force: true }));

const owner = (text: string) => writeFileSync(join(main, "owner.env"), text);
/** Runs a script of the folder `from`, where only the made-up CLIs can be reached. */
function run(from: string, script: string, ...args: string[]) {
  const env = { ...process.env, PATH: `${join(main, "../bin")}:${process.env.PATH}`, ASKED: asked };
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(from, "scripts", script), ...args], {
    cwd: from,
    env,
    encoding: "utf8",
  });
  const questions = existsSync(asked) ? readFileSync(asked, "utf8").trimEnd().split("\n") : [];
  return { status, stdout, stderr, asked: questions.map((line) => JSON.parse(line)) };
}
type Run = ReturnType<typeof run>;
/** The variables that Railway was given, by service. */
const givenTo = ({ asked }: Run): Record<string, Record<string, string>> =>
  Object.fromEntries(
    asked
      .filter(({ query }) => query.includes("variableCollectionUpsert"))
      .map(({ input }) => [input.i.serviceId, input.i.variables]),
  );
/** The variables that Vercel was given. */
const givenToSite = ({ asked }: Run): Record<string, string> =>
  Object.fromEntries(asked.filter(({ input }) => input?.key).map(({ input }) => [input.key, input.value]));

describe("railway.mjs variables", () => {
  it("names the commit of the copy that is deployed, wherever the script runs", () => {
    owner("RPC_URL_PRIMARY=https://one.example/key\nRPC_URL_SECONDARY=\n");
    for (const from of [main, copy]) {
      const done = run(from, "railway.mjs", "variables", "production", "indexer", "--from", copy);
      expect(done.stderr).toBe("");
      expect(done.stdout).toContain(`APP_COMMIT is ${old}, the commit of ${copy}\n`);
      const { indexer = {} } = givenTo(done);
      expect(indexer.APP_COMMIT).toBe(old);
      // The owner's file is only in the main folder, and a copy without it would drop his nodes without a word.
      expect(indexer.RPC_URLS_A).toMatch(/^https:\/\/one\.example\/key,https:\/\/rpc\.mainnet\./);
      expect(indexer.RPC_URLS_B).toMatch(/^https:\/\/robinhood-rpc\.publicnode\.com,/);
      expect(done.stdout).not.toContain("one.example");
    }
  });

  it("refuses a copy with changes, and what isn't a whole copy, before it asks Railway anything", () => {
    const ask = (...args: string[]) => run(main, "railway.mjs", "variables", ...args);
    expect(ask("staging", "api").stderr).toContain("staging needs --from <folder>");
    expect(ask("production", "api").stderr).toContain("production needs --from <folder>");
    expect(ask("staging", "api", "--from", join(copy, "scripts")).stderr).toContain("only a part of a copy");
    expect(ask("staging", "api", "--from", tmpdir()).stderr).toContain("not a git repository");
    writeFileSync(join(copy, "new-file"), "");
    const last = ask("staging", "api", "--from", copy);
    expect(last.stderr).toContain(`${copy} has changes that belong to no commit`);
    expect([last.status, last.asked]).toEqual([1, []]);
  });

  it("takes the commit of its own folder for the rehearsal, if nobody names another one", () => {
    expect(givenTo(run(main, "railway.mjs", "variables", "rehearsal", "indexer")).indexer?.APP_COMMIT).toBe(now);
  });

  it("says so if the owner has no file", () => {
    const without = run(main, "railway.mjs", "variables", "production", "api", "--from", copy);
    expect(without.stdout).toContain(`There's no ${join(main, "owner.env")}`);
    owner("");
    const empty = run(main, "railway.mjs", "variables", "production", "api", "--from", copy);
    expect(empty.stdout).not.toContain("There's no");
  });
});

describe("the owner's domain", () => {
  const api = () => run(main, "railway.mjs", "variables", "production", "api", "ops", "--from", copy);

  it("is the address of the website for the API, for ops and for the website itself", () => {
    owner("CUSTOM_DOMAIN=Kireal.example\n");
    const services = api();
    expect(services.stdout).toContain("The website's address is https://kireal.example, as CUSTOM_DOMAIN");
    expect(givenTo(services).api?.WEB_ORIGIN).toBe("https://kireal.example");
    expect(givenTo(services).ops?.WEB_URL).toBe("https://kireal.example");
    const site = run(main, "vercel.mjs", "variables", "production");
    expect(site.stdout).toContain("The website's address is https://kireal.example, as CUSTOM_DOMAIN");
    expect(givenToSite(site)).toMatchObject({ NEXT_PUBLIC_SITE_URL: "https://kireal.example", PREVIEW_SECRET: SECRET });
    expect(`${site.stdout}${site.stderr}`).not.toContain(SECRET);
  });

  it("changes nothing in the other environments", () => {
    owner("CUSTOM_DOMAIN=kireal.example\n");
    const staging = run(main, "railway.mjs", "variables", "staging", "api", "--from", copy);
    expect(givenTo(staging).api?.WEB_ORIGIN).toBe("https://kireal-staging.vercel.app");
    expect(staging.stdout).not.toContain("kireal.example");
  });

  it("isn't needed", () => {
    owner("CUSTOM_DOMAIN=\n");
    const services = api();
    expect(services.stdout).toContain("https://kireal-app.vercel.app, because owner.env has no CUSTOM_DOMAIN");
    expect(givenTo(services).api?.WEB_ORIGIN).toBe("https://kireal-app.vercel.app");
  });

  it("can only be a domain", () => {
    const addressWith = (domain: string) => {
      owner(`CUSTOM_DOMAIN="${domain}"\n`);
      const code = "import('./scripts/variables.mjs').then(({ placeOf }) => console.log(placeOf('production').web))";
      const { status, stdout } = spawnSync(process.execPath, ["-e", code], { cwd: main, encoding: "utf8" });
      return status === 0 ? stdout.trim() : "refused";
    };
    expect(
      ["https://kireal.example", "kireal.example/", "www.kireal.co.uk", "xn--krel-5na.xn--p1ai"].map(addressWith),
    ).toEqual([
      "https://kireal.example",
      "https://kireal.example",
      "https://www.kireal.co.uk",
      "https://xn--krel-5na.xn--p1ai",
    ]);
    for (const wrong of ["http://kireal.example", "kireal", "kireal.example/app", "kireal.example:8080", "1.2.3.4"]) {
      expect(addressWith(wrong), wrong).toBe("refused");
    }
    expect(["a b.example", "-a.example", "a..example", "https://", "*.kireal.example"].map(addressWith)).toEqual(
      Array.from({ length: 5 }, () => "refused"),
    );
  });
});
