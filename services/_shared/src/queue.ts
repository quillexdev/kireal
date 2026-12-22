import type { Address, ApiCode, Hex } from "@kireal/engine";
import { PgBoss } from "pg-boss";
import type { Log } from "./log.ts";

export const REPORT_QUEUE = "report";
export interface ReportJob {
  readonly token: Address;
  readonly quote: "ETH" | "USDG";
}
/**
 * What a finished job says. A report that can't be made is an answer too, so its job is completed. The queue only
 * repeats jobs whose worker disappeared.
 */
export type ReportOutcome =
  | { readonly hash: Hex }
  | {
      readonly error: {
        readonly code: ApiCode;
        readonly detail: Readonly<Record<string, string | number | boolean | null>>;
      };
    };

/** There is never more than one job for a key that waits or runs. */
export const jobKey = ({ token, quote }: ReportJob) => `${token}:${quote}`;

/** After this long without a sign of life, another worker takes the job. It's the shortest that pg-boss allows. */
const HEARTBEAT_SECONDS = 10;
const OPTIONS = {
  policy: "exclusive",
  notify: true,
  heartbeatSeconds: HEARTBEAT_SECONDS,
  expireInSeconds: 120,
  retryLimit: 2,
  // Requests wait for a reporter that is down. After a day, nobody waits for them any more.
  retentionSeconds: 86_400,
  deleteAfterSeconds: 86_400,
} as const;

export interface QueueOptions {
  readonly name: string;
  readonly log: Log;
  readonly max?: number;
}

function create(url: string, { name, log, max = 3 }: QueueOptions, role: "migrate" | "send" | "work"): PgBoss {
  // Goes on to the connections. Without it, a database that is stuck would keep everybody waiting forever.
  const patience = { query_timeout: role === "migrate" ? 15 * 60_000 : 15_000 };
  const boss = new PgBoss({
    ...patience,
    connectionString: url,
    application_name: `${name} queue`,
    instanceName: name,
    max,
    migrate: role === "migrate",
    schedule: false,
    supervise: role === "work",
    useListenNotify: role === "work",
    superviseIntervalSeconds: 5,
    monitorIntervalSeconds: 5,
  });
  // It copies the errors of its workers into plain objects, of which a log would only say "[object Object]".
  boss.on("error", (error: unknown) => {
    const err = error instanceof Error ? error : Object.assign(new Error("a worker's error"), error);
    log.warn({ err }, "the queue has a problem");
  });
  boss.on("warning", (warning) => log.warn({ warning }, "the queue warns"));
  return boss;
}

/** Creates or updates the queue's tables. Only the API's pre-deploy command does this. */
export async function migrateQueue(url: string, options: QueueOptions): Promise<void> {
  const boss = create(url, options, "migrate");
  try {
    await boss.start();
    const { policy, ...settings } = OPTIONS;
    if ((await boss.getQueue(REPORT_QUEUE)) === null) await boss.createQueue(REPORT_QUEUE, { policy, ...settings });
    else await boss.updateQueue(REPORT_QUEUE, settings);
  } finally {
    await boss.stop({ graceful: false });
  }
}

/** Opens the queue. Until the API's deployment has created it, this waits for up to about five minutes. */
export async function openQueue(url: string, options: QueueOptions & { role: "send" | "work" }): Promise<PgBoss> {
  const boss = create(url, options, options.role);
  await boss.start({ attempts: 14 });
  return boss;
}
