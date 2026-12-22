import { jobKey, REPORT_QUEUE, type ReportJob, type ReportOutcome } from "@kireal/service-shared/queue";
import type { PgBoss } from "pg-boss";

export interface QueuedReport {
  readonly id: string;
  readonly state: "waiting" | "running" | "finished" | "lost";
  /** What the reporter said, once it has finished. */
  readonly outcome: ReportOutcome | null;
}
export interface ReportQueue {
  /** The job that makes this report: a new one, or the one that waits or runs already. */
  request(job: ReportJob): Promise<string>;
  find(id: string): Promise<QueuedReport | null>;
}

export function reportQueue(boss: PgBoss): ReportQueue {
  return {
    async request(job) {
      const singletonKey = jobKey(job);
      // The other job can finish between the two questions. Then there is room for a new one.
      for (let round = 0; round < 5; round++) {
        const id = await boss.send(REPORT_QUEUE, job, { singletonKey });
        if (id !== null) return id;
        const [newest] = await boss.findJobs<ReportJob>(REPORT_QUEUE, {
          where: { singletonKey },
          orderBy: { createdOn: "desc" },
          limit: 1,
        });
        if (newest && ["created", "retry", "active"].includes(newest.state)) return newest.id;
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
