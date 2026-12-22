import type { ChainConfig, KirealContracts } from "@kireal/chain";
import type { Database } from "@kireal/db";
import type { ContractWatch } from "@kireal/service-shared/contracts";
import type { Readiness } from "@kireal/service-shared/health";
import type { Log } from "@kireal/service-shared/log";
import type { SettingsReader } from "./settings.ts";

/** Everything that routes need. Tests build their own. */
export interface AppContext {
  readonly env: "rehearsal" | "staging" | "production";
  readonly commit: string;
  readonly chain: ChainConfig;
  readonly contracts: KirealContracts;
  readonly explorerUrl: string | null;
  readonly db: Database;
  readonly watch: Pick<ContractWatch, "ready">;
  readonly settings: SettingsReader;
  readonly ready: Readiness;
  readonly log: Log;
}
/** What the middleware adds to each request. */
export interface AppEnv {
  Variables: { requestId: string };
}
