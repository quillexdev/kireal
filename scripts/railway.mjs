// Brings the Railway project to the shape described in docs/11, and changes nothing that already matches.
//   node scripts/railway.mjs limits              what one replica can get on the current plan
//   node scripts/railway.mjs setup [env...]      services, settings, volumes and sizes
//   node scripts/railway.mjs status              one line per service and environment
// It talks to Railway through the signed-in CLI. Secrets go through stdin and are never printed.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";

const PROJECT = "46142c2d-4c88-4e1d-ad3e-34aa581cfbe8";
const REGION = "iad";
const ALL = ["rehearsal", "staging", "production"];
const PGDATA = "/var/lib/postgresql/data";
const POSTGRES_IMAGE = "ghcr.io/railwayapp-templates/postgres-ssl:18";

/** docs/11 section 2, scaled to the Hobby plan (docs/16, D-23). */
const SERVICES = {
  Postgres: { envs: ALL, image: POSTGRES_IMAGE, cpu: 2, memory: 2, volume: PGDATA },
  api: { envs: ALL, cpu: 1, memory: 1, health: "/readyz", restart: "ON_FAILURE" },
  indexer: { envs: ALL, cpu: 1, memory: 1, health: "/readyz", restart: "ON_FAILURE" },
  reporter: { envs: ALL, cpu: 2, memory: 2, health: "/readyz", restart: "ON_FAILURE" },
  ops: { envs: ALL, cpu: 4, memory: 8, restart: "ON_FAILURE", volume: "/data" },
  chain: { envs: ["rehearsal"], cpu: 2, memory: 4, health: "/healthz", restart: "ON_FAILURE", volume: "/data" },
  workbench: { envs: ["rehearsal"], cpu: 8, memory: 8, health: "/healthz", restart: "ON_FAILURE", volume: "/data" },
  "rattle-forge": { envs: ["rehearsal"], cpu: 8, memory: 8, restart: "NEVER" },
};

mkdirSync(".run/rw", { recursive: true });
let counter = 0;
/** One call through the CLI. On Windows `railway` is a script, so it needs a shell. No argument holds user input. */
function cli(args, input) {
  return new Promise((resolve) => {
    const child = spawn("railway", args, { shell: process.platform === "win32", stdio: ["pipe", "pipe", "pipe"] });
    const timer = setTimeout(() => child.kill(), 60_000);
    let out = "",
      err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: 1, out, err: e.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, out, err });
    });
    child.stdin.end(input);
  });
}
async function gql(query, variables = {}) {
  const file = `.run/rw/q${process.pid}-${counter++}.graphql`;
  writeFileSync(file, query);
  for (let attempt = 1; ; attempt++) {
    const r = await cli(["api", "--compact", "--file", file, "--variables", "@-"], JSON.stringify(variables));
    if (r.code === 0) return JSON.parse(r.out).data;
    const text = `${r.err}${r.out}`.trim();
    if (attempt >= 4 || !/too quickly|rate|timed? ?out|temporar|50[234]|no answer|^$/i.test(text)) {
      throw new Error(`Railway API: ${text.slice(0, 600) || "no answer"}`);
    }
    await new Promise((done) => setTimeout(done, attempt * 4000));
  }
}
/** Runs at most `size` tasks at a time. */
async function pool(items, size, work) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (queue.length) await work(queue.shift());
    }),
  );
}

async function project() {
  const d = (
    await gql(
      `query($id: String!) { project(id: $id) {
      environments { edges { node { id name } } }
      services { edges { node { id name serviceInstances { edges { node { environmentId latestDeployment { status createdAt } } } } } } }
      volumes { edges { node { id volumeInstances { edges { node { environmentId serviceId mountPath sizeMB currentSizeMB } } } } } }
    } }`,
      { id: PROJECT },
    )
  ).project;
  const envs = Object.fromEntries(d.environments.edges.map(({ node }) => [node.name, node.id]));
  const services = Object.fromEntries(d.services.edges.map(({ node }) => [node.name, node]));
  const volumes = d.volumes.edges.flatMap(({ node }) => node.volumeInstances.edges.map((e) => e.node));
  return { envs, services, volumes };
}
const instance = (service, envId) => service?.serviceInstances.edges.find((e) => e.node.environmentId === envId)?.node;

async function limits(envId, serviceId) {
  const d = await gql(`query($e: String!, $s: String!) { serviceInstanceLimits(environmentId: $e, serviceId: $s) }`, {
    e: envId,
    s: serviceId,
  });
  return d.serviceInstanceLimits;
}

function postgresVariables() {
  const value = (v) => ({ value: v });
  // Railway fills in references to other variables itself.
  const of = (name) => `\${{${name}}}`;
  return {
    DATABASE_URL: value(
      `postgresql://${of("PGUSER")}:${of("POSTGRES_PASSWORD")}@${of("RAILWAY_PRIVATE_DOMAIN")}:5432/${of("PGDATABASE")}`,
    ),
    PGDATA: value(`${PGDATA}/pgdata`),
    PGDATABASE: value(of("POSTGRES_DB")),
    PGHOST: value(of("RAILWAY_PRIVATE_DOMAIN")),
    PGPASSWORD: value(of("POSTGRES_PASSWORD")),
    PGPORT: value("5432"),
    PGUSER: value(of("POSTGRES_USER")),
    POSTGRES_DB: value("railway"),
    POSTGRES_PASSWORD: value(randomBytes(24).toString("base64url")),
    POSTGRES_USER: value("postgres"),
    RAILWAY_DEPLOYMENT_DRAINING_SECONDS: value("60"),
    SSL_CERT_DAYS: value("820"),
  };
}

async function setup(only) {
  const targets = only.length ? only : ALL;
  let state = await project();
  // Services belong to the project, so create the missing ones first, one at a time.
  for (const [name, spec] of Object.entries(SERVICES)) {
    const env = spec.envs.find((e) => targets.includes(e));
    if (!env || state.services[name]) continue;
    await gql(`mutation($i: ServiceCreateInput!) { serviceCreate(input: $i) { id } }`, {
      i: { projectId: PROJECT, environmentId: state.envs[env], name },
    });
    console.log(`${name}: created`);
  }
  state = await project();
  const jobs = Object.entries(SERVICES).flatMap(([name, spec]) =>
    spec.envs.filter((e) => targets.includes(e)).map((env) => ({ env, name, spec })),
  );
  // Changes to one environment are committed one after another. Different environments don't affect each other.
  await Promise.all(
    targets.map(async (env) => {
      for (const job of jobs.filter((j) => j.env === env)) await addInstance(state, job);
    }),
  );
  state = await project();
  await pool(jobs, 6, (job) => configure(state, job));
  console.log(`${jobs.length} services match docs/11.`);
}

async function addInstance(state, { env, name, spec }) {
  const envId = state.envs[env],
    id = state.services[name].id;
  if (!envId) throw new Error(`There is no ${env} environment`);
  if (instance(state.services[name], envId)) return;
  const config = { deploy: { multiRegionConfig: { [REGION]: { numReplicas: 1 } } } };
  if (spec.image) {
    config.source = { image: spec.image };
    config.variables = postgresVariables();
    config.networking = { privateNetworkEndpoint: "postgres" };
    config.deploy.requiredMountPath = PGDATA;
  }
  await gql(
    `mutation($e: String!, $p: EnvironmentConfig, $m: String) {
      environmentPatchCommit(environmentId: $e, patch: $p, commitMessage: $m, skipDeploys: true) }`,
    { e: envId, p: { services: { [id]: config } }, m: `Add ${name}` },
  );
  console.log(`${env}/${name}: added to the environment`);
}

async function configure(state, { env, name, spec }) {
  const envId = state.envs[env],
    id = state.services[name].id;
  if (!spec.image) {
    await gql(`mutation($i: VariableUpsertInput!) { variableUpsert(input: $i) }`, {
      i: {
        projectId: PROJECT,
        environmentId: envId,
        serviceId: id,
        name: "RAILWAY_DOCKERFILE_PATH",
        value: `services/${name}/Dockerfile`,
        skipDeploys: true,
      },
    });
  }
  const settings = {};
  if (spec.restart) settings.restartPolicyType = spec.restart;
  if (spec.restart === "ON_FAILURE") settings.restartPolicyMaxRetries = 10;
  if (spec.health) Object.assign(settings, { healthcheckPath: spec.health, healthcheckTimeout: 300 });
  if (Object.keys(settings).length > 0) {
    await gql(
      `mutation($s: String!, $e: String!, $i: ServiceInstanceUpdateInput!) {
      serviceInstanceUpdate(serviceId: $s, environmentId: $e, input: $i) }`,
      { s: id, e: envId, i: settings },
    );
  }
  if (spec.volume && !state.volumes.some((v) => v.serviceId === id && v.environmentId === envId)) {
    await gql(`mutation($i: VolumeCreateInput!) { volumeCreate(input: $i) { id } }`, {
      i: { projectId: PROJECT, environmentId: envId, serviceId: id, mountPath: spec.volume, region: REGION },
    });
    console.log(`${env}/${name}: volume at ${spec.volume}`);
  }
  await gql(`mutation($i: ServiceInstanceLimitsUpdateInput!) { serviceInstanceLimitsUpdate(input: $i) }`, {
    i: { environmentId: envId, serviceId: id, vCPUs: spec.cpu, memoryGB: spec.memory },
  });
  if (spec.image && !instance(state.services[name], envId)?.latestDeployment) {
    await gql(`mutation($s: String!, $e: String!) { serviceInstanceDeployV2(serviceId: $s, environmentId: $e) }`, {
      s: id,
      e: envId,
    });
    console.log(`${env}/${name}: first deployment started`);
  }
}

async function status() {
  const { envs, services, volumes } = await project();
  for (const [env, envId] of Object.entries(envs)) {
    for (const [name, service] of Object.entries(services)) {
      const i = instance(service, envId);
      if (!i) continue;
      const v = volumes.find((x) => x.serviceId === service.id && x.environmentId === envId);
      const disk = v ? `volume ${v.mountPath} ${Math.round(v.currentSizeMB)}/${v.sizeMB} MB` : "";
      console.log([env, name, i.latestDeployment?.status ?? "not deployed", disk].join("\t"));
    }
  }
}

const [command, ...rest] = process.argv.slice(2);
if (command === "setup") await setup(rest);
else if (command === "status") await status();
else if (command === "limits") {
  const { envs, services } = await project();
  console.log(JSON.stringify(await limits(envs.production, services.Postgres.id)));
} else {
  console.error("Usage: railway.mjs <limits | setup [env...] | status>");
  process.exit(1);
}
