import { type Logger, pino } from "pino";

export type Log = Logger;

/**
 * Providers put API keys in the path or query of an RPC URL, and libraries repeat that URL in their error messages. So
 * only the host of any URL reaches a log. It works on the finished line, so nothing can slip past it.
 */
export function scrub(line: string): string {
  return line
    .replaceAll(/\b(postgres(?:ql)?):\/\/[^\s"'\\<>)]+/g, "$1://[removed]")
    .replaceAll(
      /\b(https?|wss?):\/\/(?:[^\s"'\\<>)/?#]*@)?([^\s"'\\<>)/?#@]+)([/?#][^\s"'\\<>)]*)?/g,
      (_, scheme, host, rest) => (rest && rest !== "/" ? `${scheme}://${host}/[removed]` : `${scheme}://${host}`),
    );
}

export function createLog(options: { service: string; env: string; commit: string; level?: string }): Log {
  return pino({
    level: options.level ?? "info",
    base: { service: options.service, env: options.env, commit: options.commit.slice(0, 7) },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: { level: (label) => ({ level: label }) },
    redact: {
      paths: ["authorization", "cookie", "*.authorization", "*.cookie", "*.headers.authorization", "*.headers.cookie"],
      censor: "[removed]",
    },
    serializers: { err: describeError },
    hooks: { streamWrite: scrub },
  });
}

/** Libraries attach whole requests to their errors. These are the fields that help. */
export function describeError(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { message: String(error) };
  const { code, detail, shortMessage, status } = error as Error & Record<string, unknown>;
  const message = typeof shortMessage === "string" ? shortMessage : error.message;
  return {
    type: error.name,
    message: message.slice(0, 1_000),
    ...(code === undefined ? {} : { code }),
    ...(status === undefined ? {} : { status }),
    ...(detail === undefined ? {} : { detail }),
    stack: error.stack?.split("\n").slice(1, 9).join("\n"),
    ...(error.cause === undefined ? {} : { cause: describeError(error.cause) }),
  };
}
