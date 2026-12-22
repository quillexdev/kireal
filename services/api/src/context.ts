import type { HttpBindings } from "@hono/node-server";
import type { ChainConfig, FoundToken, KirealContracts } from "@kireal/chain";
import type { Database } from "@kireal/db";
import type { ContractWatch } from "@kireal/service-shared/contracts";
import type { Conditions } from "@kireal/service-shared/health";
import type { Log } from "@kireal/service-shared/log";
import type { PublicClient } from "viem";
import type { HeadReader } from "./head.ts";
import type { ReportQueue } from "./queue.ts";
import type { SettingsReader } from "./settings.ts";
import type { TokenReader } from "./tokens.ts";

/** Everything that routes need. Tests build their own. */
export interface AppContext {
  readonly env: "rehearsal" | "staging" | "production";
  readonly commit: string;
  readonly publicUrl: string;
  /** The only site that may ask for reports. */
  readonly webOrigin: string;
  /** Shared by Kireal's own services, which sign their requests with it. */
  readonly secret: string;
  readonly reportsPerDay: number;
  /** What a day's reports may take up in the database. */
  readonly bytesPerDay: number;
  /** At this size of the database, in bytes, no new reports are made. */
  readonly databaseLimit: number;
  readonly chain: ChainConfig;
  readonly contracts: KirealContracts;
  readonly explorerUrl: string | null;
  readonly db: Database;
  readonly client: PublicClient;
  readonly head: HeadReader;
  readonly queue: ReportQueue;
  readonly tokens: TokenReader;
  /** Finds tokens by a text in the network's block explorer, or fails. Null where there is none. */
  readonly explorer: ((text: string) => Promise<readonly FoundToken[]>) | null;
  readonly watch: Pick<ContractWatch, "ready">;
  readonly settings: SettingsReader;
  readonly needs: Conditions;
  readonly log: Log;
}
/** What the middleware adds to each request. */
export interface AppEnv {
  Bindings: Partial<HttpBindings> | undefined;
  Variables: {
    requestId: string;
    /** The request comes from one of Kireal's own services. */
    signed: boolean;
  };
}
