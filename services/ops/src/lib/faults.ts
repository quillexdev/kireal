import type { OpsContext } from "../context.ts";

/** What a channel of the private chain does wrong (services/chain/fault-proxy.mjs). */
export interface Fault {
  readonly down?: boolean;
  /** Works for this many more requests, and then goes down. */
  readonly downAfter?: number;
  readonly delayMs?: number;
  readonly errors?: Readonly<Record<string, { readonly code: number; readonly message: string }>>;
  readonly rewrite?: readonly { readonly method: string; readonly find: string; readonly replace: string }[];
  readonly maxLogRange?: number;
}
/** The first source with its spare, and the second source. */
export type Channel = "a" | "spare" | "b";

/** Runs something while channels of the private chain misbehave, and repairs them afterwards. */
export async function withFaults<T>(
  { env }: OpsContext,
  faults: Readonly<Partial<Record<Channel, Fault>>>,
  run: () => Promise<T>,
): Promise<T> {
  if (env.APP_ENV !== "rehearsal") throw new Error("Only the private chain misbehaves on request");
  const { origin } = new URL(env.RPC_URLS_A[0] as string);
  const control = async (channel: string, fault?: Fault) => {
    const answer = await fetch(`${origin}/control/${channel}`, {
      signal: AbortSignal.timeout(10_000),
      ...(fault ? { method: "PUT", body: JSON.stringify(fault) } : { method: "DELETE" }),
    });
    if (!answer.ok) throw new Error(`The fault proxy answered ${answer.status} for channel ${channel}`);
  };
  try {
    for (const [channel, fault] of Object.entries(faults)) await control(channel, fault);
    return await run();
  } finally {
    for (const channel of Object.keys(faults)) await control(channel);
  }
}
