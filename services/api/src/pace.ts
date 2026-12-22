/**
 * The answer, if it comes in time, and otherwise null. The question goes on either way, so that whoever remembers its
 * answer has it the next time.
 */
export async function within<T>(ms: number, question: Promise<T>): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((done) => {
    timer = setTimeout(done, ms, null);
  });
  try {
    return await Promise.race([question, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Lets only so many questions go on at once. The others wait in line. */
export function gate(max: number): <T>(question: () => Promise<T>) => Promise<T> {
  const line: (() => void)[] = [];
  let running = 0;
  return async (question) => {
    if (running < max) running++;
    else await new Promise<void>((go) => line.push(go));
    try {
      return await question();
    } finally {
      const next = line.shift();
      if (next) next();
      else running--;
    }
  };
}
/** For questions that keep the database busy. Short ones always find it free. */
export const heavy = gate(4);
