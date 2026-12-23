"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { InputsAnswer, InputsQuestion } from "./inputs.worker";

/** Reads the inputs of a report again, in a worker. `reset` also ends one that is still at it. */
export function useInputCheck() {
  const [state, setState] = useState<InputsAnswer | null>(null);
  const worker = useRef<Worker | null>(null);
  const end = useCallback(() => {
    worker.current?.terminate();
    worker.current = null;
  }, []);
  useEffect(() => end, [end]);

  const start = (question: InputsQuestion) => {
    end();
    setState({ at: "running", stage: "finding", requests: 0 });
    const started = new Worker(new URL("./inputs.worker.ts", import.meta.url), { type: "module" });
    worker.current = started;
    const take = (answer: InputsAnswer) => {
      // This one was ended, and its last message was already on its way.
      if (worker.current !== started) return;
      if (answer.at !== "running") end();
      setState(answer);
    };
    started.onmessage = ({ data }: MessageEvent<InputsAnswer>) => take(data);
    started.onerror = () => take({ at: "failed", isList: false });
    started.postMessage(question);
  };
  const reset = () => {
    end();
    setState(null);
  };
  return { state, start, reset };
}
