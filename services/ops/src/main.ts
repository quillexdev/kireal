import { acceptance } from "./commands/acceptance.ts";
import { checkMainnetContracts } from "./commands/check-contracts.ts";
import { contractsDeploy } from "./commands/contracts-deploy.ts";
import { idle } from "./commands/idle.ts";
import { indexRebuild } from "./commands/index-rebuild.ts";
import { indexSample } from "./commands/index-sample.ts";
import { infraDeploy } from "./commands/infra-deploy.ts";
import { preflightRpc } from "./commands/preflight-rpc.ts";
import { rehearsalFund } from "./commands/rehearsal-fund.ts";
import { rehearsalReset } from "./commands/rehearsal-reset.ts";
import { tryReports } from "./commands/try-reports.ts";
import { type Command, runWithContext } from "./context.ts";

/** Commands that only look at public networks. They run anywhere, also on the workbench, and return if they passed. */
const PUBLIC: Record<string, (args: readonly string[]) => Promise<boolean>> = {
  "check-contracts": checkMainnetContracts,
  "preflight-rpc": preflightRpc,
  "try-reports": tryReports,
};
/** Commands that belong to one environment. They need its variables, and only the `ops` service has those. */
const COMMANDS: Record<string, Command> = {
  acceptance,
  "contracts-deploy": contractsDeploy,
  idle,
  "index-rebuild": indexRebuild,
  "index-sample": indexSample,
  "infra-deploy": infraDeploy,
  "rehearsal-fund": rehearsalFund,
  "rehearsal-reset": rehearsalReset,
};

const [name = "", ...args] =
  process.argv.length > 2 ? process.argv.slice(2) : (process.env.OPS_COMMAND ?? "").split(" ").filter(Boolean);
const open = PUBLIC[name];
const command = COMMANDS[name];
if (open) process.exitCode = (await open(args)) ? 0 : 1;
else if (command) await runWithContext(name, command, args);
else {
  console.error(
    `Unknown command "${name}". Commands: ${Object.keys({ ...PUBLIC, ...COMMANDS })
      .sort()
      .join(", ")}`,
  );
  process.exitCode = 64;
}
