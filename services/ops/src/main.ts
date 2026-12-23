import { acceptance } from "./commands/acceptance.ts";
import { autopilot } from "./commands/autopilot.ts";
import { backup } from "./commands/backup.ts";
import { checkMainnetContracts } from "./commands/check-contracts.ts";
import { contractsDeploy } from "./commands/contracts-deploy.ts";
import { contractsVerify } from "./commands/contracts-verify.ts";
import { correct } from "./commands/correct.ts";
import { evidence } from "./commands/evidence.ts";
import { failureSnapshot } from "./commands/failure-snapshot.ts";
import { gateEvidence } from "./commands/gate-evidence.ts";
import { idle } from "./commands/idle.ts";
import { indexCheck } from "./commands/index-check.ts";
import { indexRebuild } from "./commands/index-rebuild.ts";
import { indexSample } from "./commands/index-sample.ts";
import { infraDeploy } from "./commands/infra-deploy.ts";
import { canary, estimateFunding, gateMainnet, launchReset, openSite, status } from "./commands/launch.ts";
import { lockAudit } from "./commands/lock-audit.ts";
import { locksPause, locksResume } from "./commands/locks-pause.ts";
import { notice } from "./commands/notice.ts";
import { preflightRpc } from "./commands/preflight-rpc.ts";
import { recomputeAudit } from "./commands/recompute-audit.ts";
import { rehearsalFund } from "./commands/rehearsal-fund.ts";
import { rehearsalReset } from "./commands/rehearsal-reset.ts";
import { restoreTest } from "./commands/restore-test.ts";
import { tryReports } from "./commands/try-reports.ts";
import { type Command, runWithContext } from "./context.ts";
import { runOnce } from "./once.ts";

type Commands<T = Command> = Readonly<Record<string, T>>;

/** Commands that only look at public networks. They run anywhere, also on the workbench, and return if they passed. */
const PUBLIC: Commands<(args: readonly string[]) => Promise<boolean>> = {
  "check-contracts": checkMainnetContracts,
  "preflight-rpc": preflightRpc,
  "try-reports": tryReports,
};

// All others belong to one environment. They need its variables, and only the `ops` service has those. Which of them
// need a node of RPC_URLS_A is decided here, by the list that each of them is in.

/** These go on until their container stops. They wait for a node that is away. */
const SERVICES: Commands = { autopilot, idle };
/** These can't do their work without such a node, so they look for one before they do anything. */
const WITH_NODE: Commands = {
  acceptance,
  canary,
  "contracts-deploy": contractsDeploy,
  "estimate-funding": estimateFunding,
  "index-check": indexCheck,
  "index-rebuild": indexRebuild,
  "infra-deploy": infraDeploy,
  "lock-audit": lockAudit,
  "rehearsal-fund": rehearsalFund,
  "rehearsal-reset": rehearsalReset,
};
/** These still work when all of those nodes are away. `index-sample` only asks the nodes in its arguments. */
const WITHOUT_NODE: Commands = {
  backup,
  "contracts-verify": contractsVerify,
  correct,
  evidence,
  "failure-snapshot": failureSnapshot,
  "gate-evidence": gateEvidence,
  "gate-mainnet": gateMainnet,
  "index-sample": indexSample,
  "launch-reset": launchReset,
  "locks-pause": locksPause,
  "locks-resume": locksResume,
  notice,
  "open-site": openSite,
  "recompute-audit": recomputeAudit,
  "restore-test": restoreTest,
  status,
};

const find = <T>(commands: Commands<T>, name: string) => (Object.hasOwn(commands, name) ? commands[name] : undefined);

const given = process.argv.slice(2);
const fromVariable = (process.env.OPS_COMMAND ?? "").split(" ").filter(Boolean);
const [name = "", ...args] = given.length > 0 ? given : fromVariable;
const open = find(PUBLIC, name);
const service = find(SERVICES, name);
const asking = find(WITH_NODE, name);
const command = asking ?? find(WITHOUT_NODE, name);

if (service) await runWithContext(name, service, args, { goesOn: true });
else if (!open && !command) {
  const names = Object.keys({ ...PUBLIC, ...SERVICES, ...WITH_NODE, ...WITHOUT_NODE }).sort();
  console.error(`Unknown command "${name}". Commands: ${names.join(", ")}`);
  process.exitCode = 64;
} else if (given.length === 0) await runOnce([name, ...args]);
else if (open) process.exitCode = (await open(args)) ? 0 : 1;
else if (command) await runWithContext(name, command, args, { asksNode: asking !== undefined });
