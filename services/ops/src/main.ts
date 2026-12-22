import { checkMainnetContracts } from "./commands/check-contracts.ts";
import { preflightRpc } from "./commands/preflight-rpc.ts";

/** Every command returns whether it passed. */
const COMMANDS: Record<string, (args: readonly string[]) => Promise<boolean>> = {
  "check-contracts": checkMainnetContracts,
  "preflight-rpc": preflightRpc,
};

const [name = "", ...args] =
  process.argv.length > 2 ? process.argv.slice(2) : (process.env.OPS_COMMAND ?? "").split(" ").filter(Boolean);
const command = COMMANDS[name];
if (command) process.exitCode = (await command(args)) ? 0 : 1;
else {
  console.error(`Unknown command "${name}". Commands: ${Object.keys(COMMANDS).join(", ")}`);
  process.exitCode = 64;
}
