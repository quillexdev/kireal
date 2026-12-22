import { Worker } from "node:worker_threads";

/** What an engine makes of a snapshot: a result file, or the code of its refusal. */
export type EngineAnswer = { readonly result: Uint8Array } | { readonly code: string };
/** It throws if the engine gives no answer at all. */
export type Engine = (snapshot: Uint8Array) => Promise<EngineAnswer>;

/** An engine that needed too long. It says nothing about the result. */
export class EngineTimeout extends Error {
  constructor(engine: string, ms: number) {
    super(`Engine ${engine} needed more than ${ms} ms`);
    this.name = "EngineTimeout";
  }
}

/**
 * The TypeScript engine, the same one that browsers run. The largest snapshots take seconds, so it works in a thread of
 * its own. Other reports and health checks don't wait for it.
 */
export function engineA(script: URL, timeoutMs = 20_000): Engine {
  return (snapshot) =>
    new Promise((resolve, reject) => {
      const worker = new Worker(script, { workerData: snapshot, resourceLimits: { maxOldGenerationSizeMb: 512 } });
      const timer = setTimeout(() => {
        reject(new EngineTimeout("A", timeoutMs));
        void worker.terminate();
      }, timeoutMs);
      const settle = (done: () => void) => {
        clearTimeout(timer);
        done();
      };
      worker.once("message", (answer: EngineAnswer) => settle(() => resolve(answer)));
      worker.once("error", (error) => settle(() => reject(error)));
      // After an answer this changes nothing.
      worker.once("exit", (code) =>
        settle(() => reject(new Error(`Engine A ended with code ${code}, without a word`))),
      );
    });
}
