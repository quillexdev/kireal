import { parentPort, workerData } from "node:worker_threads";
import { computeReport, KirealError } from "@kireal/engine";
import type { EngineAnswer } from "./engine-a.ts";

/** One thread computes one report. */
function compute(snapshot: Uint8Array): EngineAnswer {
  try {
    return { result: computeReport(snapshot).result };
  } catch (error) {
    if (error instanceof KirealError) return { code: error.code };
    throw error;
  }
}
parentPort?.postMessage(compute(workerData));
