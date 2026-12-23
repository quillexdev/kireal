import { jobKey, REPORT_QUEUE, type ReportJob, type ReportOutcome } from "@kireal/service-shared/queue";
import type { PgBoss } from "pg-boss";

export interface QueuedReport {
  readonly id: string;
  readonly state: "waiting" | "running" | "finished" | "lost";
  /** What the reporter said, once it has finished. */
  readonly outcome: ReportOutcome | null;
}
export interface ReportQueue {
  /** The job for this report that waits or runs already. */
  running(job: ReportJob): Promise<string | null>;
  /** A new job for this report, or the one that somebody else has just made. */
  request(job: ReportJob): Promise<string>;
  find(id: string): Promise<QueuedReport | null>;
}

export function reportQueue(boss: PgBoss): ReportQueue {
  const running = async (job: ReportJob): Promise<string | null> => {
    const [newest] = await boss.findJobs<ReportJob>(REPORT_QUEUE, {
      where: { singletonKey: jobKey(job) },
      orderBy: { createdOn: "desc" },
      limit: 1,
    });
    return newest && ["created", "retry", "active"].includes(newest.state) ? newest.id : null;
  };
  return {
    running,
    async request(job) {
      // The other job can finish between the two questions. Then there is room for a new one.
      for (let round = 0; round < 5; round++) {
        const id = (await boss.send(REPORT_QUEUE, job, { singletonKey: jobKey(job) })) ?? (await running(job));
        if (id !== null) return id;
      }
      throw new Error("The queue neither takes the job nor has it");
    },
    async find(id) {
      const [job] = await boss.findJobs<ReportJob>(REPORT_QUEUE, { where: { id } });
      if (!job) return null;
      switch (job.state) {
        case "created":
        case "retry":
          return { id, state: "waiting", outcome: null };
        case "active":
          return { id, state: "running", outcome: null };
        case "completed":
          return { id, state: "finished", outcome: job.output as ReportOutcome };
        default:
          return { id, state: "lost", outcome: null };
      }
    },
  };
}
