import { z } from "zod";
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

/** Changes a channel, or gives back what all of them are doing. */
async function control({ env }: OpsContext, path = "", fault?: Fault | null): Promise<unknown> {
  if (env.APP_ENV !== "rehearsal") throw new Error("Only the private chain misbehaves on request");
  const { origin } = new URL(env.RPC_URLS_A[0] as string);
  const answer = await fetch(`${origin}/control/${path}`, {
    signal: AbortSignal.timeout(10_000),
    ...(fault === undefined ? {} : fault ? { method: "PUT", body: JSON.stringify(fault) } : { method: "DELETE" }),
  });
  if (!answer.ok) throw new Error(`The fault proxy answered ${answer.status} for "${path}"`);
  return answer.json();
}

/** How many requests a channel has had since it began to misbehave. */
export async function requestsTo(context: OpsContext, channel: Channel): Promise<number> {
  const channels = z.record(z.string(), z.object({ requests: z.number() })).parse(await control(context));
  return channels[channel]?.requests ?? 0;
}

/** Runs something while channels of the private chain misbehave, and repairs them afterwards. */
export async function withFaults<T>(
  context: OpsContext,
  faults: Readonly<Partial<Record<Channel, Fault>>>,
  run: () => Promise<T>,
): Promise<T> {
  try {
    for (const [channel, fault] of Object.entries(faults)) await control(context, channel, fault);
    return await run();
  } finally {
    for (const channel of Object.keys(faults)) await control(context, channel, null);
  }
}
