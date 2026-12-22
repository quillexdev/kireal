// Creates the wallets of an environment (docs/10 section 6). Runs once, on the owner's computer.
//   node services/ops/scripts/create-wallets.mjs [--rotate] <env> [<env>...]
//   node services/ops/scripts/create-wallets.mjs --addresses <env>...   writes the addresses again, from the backup
//   node services/ops/scripts/create-wallets.mjs --reveal <env>         only for the owner, in a terminal
//
// Keys go to Railway through stdin and to an encrypted backup in .secrets/. They're never printed, never passed as an
// argument and never written unencrypted. Only addresses reach the screen and deployments/environments.json.
// It needs viem in its own folder:
//   pnpm --dir .run/wallets --ignore-workspace add viem@2.58.14 --ignore-scripts --config.minimum-release-age=4320
import { spawn, spawnSync } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const secrets = join(root, ".secrets");
const publicFile = join(root, "deployments/environments.json");
const OPS = "df5b4c25-e7a1-459f-9637-dd5e59db0cf2";
const ENVIRONMENTS = {
  rehearsal: {
    id: "ae91486c-2837-4fda-aecd-e0eebb42aaa1",
    wallets: ["DEPLOYER_PRIVATE_KEY", "TEST_INFRA_PRIVATE_KEY", "TEST_MNEMONIC"],
  },
  staging: {
    id: "03446bb1-8313-4ae3-8ac3-26cf1afefafa",
    wallets: ["DEPLOYER_PRIVATE_KEY", "TEST_INFRA_PRIVATE_KEY", "TEST_MNEMONIC"],
  },
  production: {
    id: "9494a88f-15b7-4201-b30a-a4bc17346544",
    wallets: ["DEPLOYER_PRIVATE_KEY", "CANARY_PRIVATE_KEY"],
  },
};
const TEST_WALLETS = 10;
const SCRYPT = { N: 2 ** 17, r: 8, p: 1, maxmem: 2 ** 28 };

async function loadViem() {
  const from = createRequire(join(root, ".run/wallets/package.json"));
  const [main, accounts] = await Promise.all(
    ["viem", "viem/accounts"].map((name) => import(pathToFileURL(from.resolve(name)).href)),
  );
  return { ...main, ...accounts };
}

function encrypt(value, password) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", scryptSync(password, salt, 32, SCRYPT), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  const text = (bytes) => bytes.toString("base64");
  const { N, r, p } = SCRYPT;
  return JSON.stringify(
    {
      version: 1,
      kdf: { name: "scrypt", N, r, p, salt: text(salt) },
      cipher: { name: "aes-256-gcm", iv: text(iv), tag: text(cipher.getAuthTag()) },
      data: text(data),
    },
    null,
    2,
  );
}
function decrypt(file, password) {
  const { kdf, cipher, data } = JSON.parse(file);
  const bytes = (text) => Buffer.from(text, "base64");
  const key = scryptSync(password, bytes(kdf.salt), 32, { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: SCRYPT.maxmem });
  const decipher = createDecipheriv(cipher.name, key, bytes(cipher.iv));
  decipher.setAuthTag(bytes(cipher.tag));
  return JSON.parse(Buffer.concat([decipher.update(bytes(data)), decipher.final()]).toString("utf8"));
}

const backupFile = (env) => join(secrets, `${env}.wallets.enc`);
const passwordFile = (env) => join(secrets, `${env}.password.txt`);
const readBackup = (env) => decrypt(readFileSync(backupFile(env), "utf8"), readFileSync(passwordFile(env), "utf8"));

/** Only the current user may open the folder. */
function protectFolder() {
  mkdirSync(secrets, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") return chmodSync(secrets, 0o700);
  const user = `${process.env.USERDOMAIN}\\${process.env.USERNAME}`;
  const result = spawnSync("icacls", [secrets, "/inheritance:r", "/grant:r", `${user}:(OI)(CI)F`], { stdio: "ignore" });
  if (result.status !== 0) throw new Error("Couldn't restrict .secrets to the current user");
}

/** One call through the Railway CLI. On Windows it's a script, so it needs a shell. No argument ever holds a secret. */
function railway(args, input = "") {
  return new Promise((resolve, reject) => {
    const child = spawn("railway", args, { shell: process.platform === "win32", stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    // Error text could repeat the input, so it's dropped on purpose.
    child.stderr.resume();
    child.on("error", () => reject(new Error(`railway ${args[0]} couldn't start`)));
    child.on("close", (code) =>
      code === 0 ? resolve(out) : reject(new Error(`railway ${args.slice(0, 2).join(" ")} ended with ${code}`)),
    );
    child.stdin.end(input);
  });
}
const variables = async (env) =>
  JSON.parse(await railway(["variable", "list", "--service", "ops", "--environment", env, "--json"]));

/** After this, Railway hands the values to the service, but nobody can read them back. */
async function seal(env, names) {
  mkdirSync(join(root, ".run/rw"), { recursive: true });
  const query = ".run/rw/seal-wallets.graphql";
  writeFileSync(
    join(root, query),
    `mutation($e: String!, $p: EnvironmentConfig, $m: String) {
      environmentPatchCommit(environmentId: $e, patch: $p, commitMessage: $m, skipDeploys: true) }`,
  );
  const sealed = Object.fromEntries(names.map((name) => [name, { isSealed: true }]));
  const input = {
    e: ENVIRONMENTS[env].id,
    m: "Seal the wallet variables",
    p: { services: { [OPS]: { variables: sealed } } },
  };
  await railway(["api", "--compact", "--file", query, "--variables", "@-"], JSON.stringify(input));
}

function createWallets(viem, names) {
  return Object.fromEntries(
    names.map((name) => [
      name,
      name === "TEST_MNEMONIC" ? viem.generateMnemonic(viem.english) : viem.generatePrivateKey(),
    ]),
  );
}

/** Everything that follows from the wallets and that anyone may know. */
function publicAddresses(viem, wallets) {
  const of = (key) => viem.privateKeyToAccount(key).address.toLowerCase();
  const created = (from, nonce) => viem.getContractAddress({ from, nonce: BigInt(nonce) }).toLowerCase();
  const treasury = of(wallets.DEPLOYER_PRIVATE_KEY);
  const addresses = {
    treasury,
    math: created(treasury, 0),
    locks: created(treasury, 1),
    reports: created(treasury, 2),
  };
  if (wallets.CANARY_PRIVATE_KEY) addresses.canary = of(wallets.CANARY_PRIVATE_KEY);
  if (wallets.TEST_INFRA_PRIVATE_KEY) {
    const infra = of(wallets.TEST_INFRA_PRIVATE_KEY);
    // The order of docs/10 section 3. services/ops/src/lib/infra.ts deploys them.
    const nonces = {
      weth: 0,
      v3Factory: 1,
      v3Quoter: 2,
      poolManager: 3,
      stateView: 4,
      v4Quoter: 5,
      usdg: 10,
      multicall: 14,
    };
    addresses.testInfra = infra;
    addresses.uniswap = Object.fromEntries(Object.entries(nonces).map(([name, n]) => [name, created(infra, n)]));
  }
  if (wallets.TEST_MNEMONIC) {
    addresses.testWallets = Array.from({ length: TEST_WALLETS }, (_, addressIndex) =>
      viem.mnemonicToAccount(wallets.TEST_MNEMONIC, { addressIndex }).address.toLowerCase(),
    );
  }
  return addresses;
}

async function create(viem, env, rotate) {
  const { wallets: names } = ENVIRONMENTS[env];
  const current = await variables(env);
  const present = names.filter((name) => name in current);
  if (present.length === names.length && !rotate) {
    throw new Error(`${env} already has its wallets (${present.join(", ")}). Use --rotate to replace them.`);
  }
  let wallets;
  if (rotate || !existsSync(backupFile(env))) {
    if (!rotate && present.length > 0) throw new Error(`${env} has ${present.join(", ")}, but there's no backup of it`);
    if (existsSync(backupFile(env))) {
      // An old wallet may still hold funds, so its backup is kept.
      const old = join(secrets, "old", `${env}-${new Date().toISOString().replaceAll(/[:.]/g, "-")}`);
      mkdirSync(old, { recursive: true });
      renameSync(backupFile(env), join(old, `${env}.wallets.enc`));
      renameSync(passwordFile(env), join(old, `${env}.password.txt`));
    }
    wallets = createWallets(viem, names);
    const password = randomBytes(32).toString("base64url");
    writeFileSync(passwordFile(env), password, { mode: 0o600, flag: "wx" });
    writeFileSync(backupFile(env), encrypt(wallets, password), { mode: 0o600, flag: "wx" });
  }
  // From here on the backup is the only source, which also proves that it can be opened. If an earlier run stopped
  // halfway, this one continues with the same wallets.
  wallets = readBackup(env);
  const missing = names.filter((name) => rotate || !present.includes(name));
  for (const name of missing) {
    const to = ["--service", "ops", "--environment", env, "--skip-deploys"];
    await railway(["variable", "set", name, "--stdin", ...to], wallets[name]);
  }
  const stored = await variables(env);
  const wrong = missing.filter((name) => stored[name] !== wallets[name]);
  if (wrong.length > 0) throw new Error(`Railway didn't store ${wrong.join(", ")} of ${env} correctly`);
  await seal(env, names);
  // Railway applies this in the background.
  for (let attempt = 1; ; attempt++) {
    const sealed = await variables(env);
    const readable = names.filter((name) => sealed[name] !== null);
    if (readable.length === 0) return publicAddresses(viem, wallets);
    if (attempt === 10) throw new Error(`${readable.join(", ")} of ${env} can still be read`);
    await new Promise((done) => setTimeout(done, 3000));
  }
}

const args = process.argv.slice(2);
const mode = args[0]?.startsWith("--") ? args.shift() : "--create";
const envs = args;
if (
  !["--create", "--rotate", "--addresses", "--reveal"].includes(mode) ||
  envs.length === 0 ||
  envs.some((env) => !Object.hasOwn(ENVIRONMENTS, env))
) {
  console.error("Usage: create-wallets.mjs [--rotate | --addresses | --reveal] <rehearsal | staging | production>...");
  process.exit(64);
}
if (mode === "--reveal") {
  if (!process.stdout.isTTY) throw new Error("--reveal only works in a terminal, so that no log ever holds a key");
  for (const env of envs) console.log(env, readBackup(env));
  process.exit(0);
}

const viem = await loadViem();
const file = existsSync(publicFile) ? JSON.parse(readFileSync(publicFile, "utf8")) : {};
if (mode !== "--addresses") protectFolder();
for (const env of envs) {
  file[env] =
    mode === "--addresses" ? publicAddresses(viem, readBackup(env)) : await create(viem, env, mode === "--rotate");
  writeFileSync(publicFile, `${JSON.stringify(file, null, 2)}\n`);
  console.log(env, file[env]);
}
